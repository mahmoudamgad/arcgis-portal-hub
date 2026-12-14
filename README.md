# ArcGIS Web MCP

MCP server for **ArcGIS Online** and **ArcGIS Enterprise**. You sign in with your own ArcGIS account; the server
never sees your password and can only do what your account can do.

**Server URL:** your own, after `npx wrangler deploy` (see [README.ar.md](README.ar.md) for the Arabic deployment guide)

**Documentation URL:** `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/`

> **Self-hosted copy.** This fork of [Ahmed-salah-muhammed/ArcGIS_Web_MCP](https://github.com/Ahmed-salah-muhammed/ArcGIS_Web_MCP)
> runs **locally over stdio** on the machine that can reach the portal (no Cloudflare needed), and keeps the Cloudflare
> Worker path as a secondary option. `ARCGIS_PORTAL_URL` is an environment variable in both paths, the developer's
> personal details are removed, and the committed KV namespace id is gone. Arabic step-by-step: [README.ar.md](README.ar.md).

## Run locally (stdio, no Cloudflare)

**Requires Node.js 22 or newer.** On an older Node the server now refuses to start and prints why, instead of hanging.

For a portal on an intranet or behind a VPN, run the tools on the machine that can see it:

```bash
npm ci
cp .dev.vars.example .dev.vars      # ARCGIS_PORTAL_URL, AUTH_MODE=password, ARCGIS_USERNAME, ARCGIS_PASSWORD
npm run build:local                 # -> dist/local.mjs
node dist/local.mjs                 # stdio MCP server; logs go to stderr
```

Register it with your MCP client:

```bash
claude mcp add -s user arcgis -- node /absolute/path/arcgis-web-mcp-portal/dist/local.mjs
```

`-s user` registers it for every project; without it Claude Code keeps it in the current project only.

`.vscode/mcp.json` in this repository already points at `dist/local.mjs`.

### Run it straight from GitHub with npx (no clone, no build)

`dist/local.mjs` is committed, and `package.json` exposes it as the `arcgis-portal-hub` bin, so npx can run it:

```bash
npx -y github:mahmoudamgad/arcgis-portal-hub
```

Settings come from the environment, since there is no project folder next to the package:

```bash
ARCGIS_PORTAL_URL=https://gis.example.com/portal AUTH_MODE=token ARCGIS_TOKEN=... \
  npx -y github:mahmoudamgad/arcgis-portal-hub
```

```bash
# macOS / Linux
claude mcp add -s user arcgis \
  --env ARCGIS_PORTAL_URL=https://gis.example.com/portal \
  --env AUTH_MODE=token --env ARCGIS_TOKEN=your_token \
  -- npx -y github:mahmoudamgad/arcgis-portal-hub
```

```bat
:: Windows (cmd): npx resolves to a .cmd shim, so it needs cmd /c
claude mcp add -s user arcgis ^
  --env ARCGIS_PORTAL_URL=https://gis.example.com/portal ^
  --env AUTH_MODE=token ^
  --env ARCGIS_TOKEN=your_token ^
  -- cmd /c npx -y github:mahmoudamgad/arcgis-portal-hub
```

The first `npx` clones and packs the repository (measured: ~85 s here), which is longer than the 30 s an MCP client
like Claude Code waits by default. Warm the cache once by running the command yourself before registering it, or raise
the client's timeout (`MCP_TIMEOUT=120000` for Claude Code). After the first run it starts from the npx cache in about a
second.

`AUTH_MODE` for the local server:

| Mode | Needs | Notes |
| --- | --- | --- |
| `password` (default) | `ARCGIS_USERNAME`, `ARCGIS_PASSWORD` | `generateToken` with `client=referer` and `ARCGIS_REFERER`, sent to the token service the portal names in `/sharing/rest/info` (`authInfo.tokenServicesUrl`), falling back to `<portal>/sharing/rest/generateToken` when the portal does not answer. The token is renewed before it expires and once more on a `498`. Does not work for accounts behind SSO/2FA or when an administrator disabled token generation. |
| `token` | `ARCGIS_TOKEN` | a token you already have; it cannot be renewed, so an expired token stops the server with a clear message |
| `oauth` | `ARCGIS_CLIENT_ID` (redirect URI `http://localhost:8765/callback`) | authorization code + PKCE in the browser, tokens cached in `~/.arcgis-web-mcp` and refreshed |

**`AUTH_MODE=token` is the documented default.** It is the only mode that passes SSO, MFA and an organization that
disabled token generation, and the only one that needs no password anywhere. Get a token with:

```bash
curl -s "https://gis.example.com/portal/sharing/rest/generateToken" \
  -d "username=YOUR_USER&password=YOUR_PASSWORD&client=referer&referer=http://localhost:3000&expiration=120&f=json"
```

(or Profile -> Security -> Generate Token in the portal) and put it in `ARCGIS_TOKEN`.

**Warning:** `AUTH_MODE=password` writes the password as plain text into the client's config file (`~/.claude.json`,
`.mcp.json`) when `ARCGIS_PASSWORD` is set there - MCP clients store server settings as ordinary JSON. With password
mode, keep it in `.dev.vars` only (mode 600) and out of version control. `token` mode avoids that: what sits in the
file is a short-lived token you can revoke in the portal.

Errors name what failed: the URL (never the token), the HTTP status, the content type, and the first ~500 characters of
the body. Sign-in problems also carry a classification in the envelope's `auth` field: `sso` (the portal answered with
an identity provider's login page), `mfa` (the account needs a second factor `generateToken` cannot do), or
`token_disabled` (an administrator turned token generation off). Codes `498`/`499` keep reporting as `token_expired`
and are retried once with a fresh token; `403` reports as `forbidden`.

`portal_rest`, like every tool, signs its requests with the session's own token rather than one supplied by the
caller, so a `498`/`403` cannot be reproduced from a caller token through it. The classification is covered by unit
tests (`test/arcgis-errors.test.ts`, `test/scrub.test.ts`), and the `auth` field appears when the portal itself answers
that way.

`node scripts/local-smoke.mjs` proves the whole path against a mock portal, with no account: handshake, 20 tools,
`portal_whoami`, `portal_search`, and the `generateToken` request shape.

## Architecture

![ArcGIS Web MCP architecture](public/arcgis-web-mcp-architecture.svg)

## Connect

The first time, a browser window opens: click **Approve**, then sign in with ArcGIS.

### Claude (desktop and web)

**Settings → Connectors → Add custom connector** → paste the server URL.

### Claude Code

```bash
claude mcp add --transport http arcgis https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/mcp
```

Or run it through `mcp-remote` on your machine:

```bash
claude mcp add arcgis -- npx mcp-remote https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/mcp
```

### Google Antigravity, Claude Desktop, Cursor, Windsurf and other clients

Add this to the client's MCP config ([Node.js](https://nodejs.org) required), then restart the client:

```json
{
  "mcpServers": {
    "Arcgis_Web_MCP": {
      "command": "npx",
      "args": ["mcp-remote", "https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/mcp"]
    }
  }
}
```

| Client | Config |
| --- | --- |
| Google Antigravity | Agent panel → **MCP Servers → Manage MCP Servers → View raw config** (`mcp_config.json`) |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` (Windows), `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) |
| Cursor | `~/.cursor/mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |

### VS Code

`.vscode/mcp.json`:

```json
{
  "servers": {
    "arcgis": { "type": "http", "url": "https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/mcp" }
  }
}
```

## Sign-in modes (`AUTH_MODE`)

`AUTH_MODE` in `wrangler.jsonc` picks how the Worker gets an ArcGIS token.

| Mode | Who signs in | What it needs | Use it when |
| --- | --- | --- | --- |
| `oauth` (default) | every MCP user, with their own ArcGIS account | an ArcGIS OAuth 2.0 app: `ARCGIS_CLIENT_ID` secret, redirect URI `<worker>/callback` | several people use the server, or the accounts use SSO/2FA |
| `password` | nobody: the Worker signs in as one fixed account | `ARCGIS_USERNAME`, `ARCGIS_PASSWORD`, `MCP_ACCESS_KEY` secrets | you cannot create an OAuth app yet, and one account is enough |

In `password` mode the Worker calls `POST {portal}/sharing/rest/generateToken` (username, password, `client=referer`,
`referer=<worker origin>`, `expiration=ARCGIS_TOKEN_EXPIRATION` minutes), keeps the token in the `OAUTH_KV` namespace
under `arcgis:password-token`, and renews it from the same credentials before it expires. The MCP client still
completes the Worker's own OAuth handshake; the consent page asks for `MCP_ACCESS_KEY` instead of sending you to ArcGIS,
so a stranger who finds the URL cannot use the account.

`password` mode does **not** work when:

- the ArcGIS account signs in through an enterprise identity provider (SAML, LDAP, OpenID Connect) or uses multi-factor
  authentication: `generateToken` then answers with an error;
- an administrator has switched token generation off for the organization;
- more than one person needs their own permissions, since every client acts as that one account.

## Tools

| Tool | What it does |
| --- | --- |
| `portal_whoami` | Who is signed in: user, role, organization, what the account can do |
| `portal_search` | Search items by text, type, owner or tags |
| `portal_geocode` | Address to coordinates and back, with your organization's geocoder |
| `portal_geometry` | Project, buffer, measure areas and lengths, distance between geometries (no credits) |
| `portal_audit` | Read-only review: sharing levels, public layers anyone can edit, unused items, credits and storage |
| `portal_item` | Read, update, move, protect or delete an item; dependencies; export to CSV, GeoJSON, File Geodatabase...; publish/export job status; automatic summary and tags |
| `portal_item_create` | Create an item of any type from JSON, with its file resources written in the same call (Dashboard, Experience Builder, Web Map, Feature Collection) |
| `portal_item_data_update` | Replace an item's JSON data (the `text` parameter of the update operation) |
| `portal_item_resources` | List, read, write or delete an item's file resources, e.g. `config/config.json` for Experience Builder (multipart upload) |
| `portal_item_clone` | Clone an item with its data, typeKeywords and text/JSON resources, so a dashboard or ExB template actually opens |
| `portal_folders` | List, create and delete folders |
| `portal_share` | Share with your organization, groups or everyone |
| `portal_publish` | Publish CSV, GeoJSON or an uploaded file as a hosted feature layer |
| `portal_layer_query` | Describe a layer, query rows (or GeoJSON), count, statistics, distinct values, extent, attachments and related records; filter by place (near a point, inside an area) |
| `portal_layer_edit` | Add, update and delete features; calculate fields; append an uploaded file's rows (with upsert); add and delete attachments |
| `portal_layer_schema` | Fields, capabilities, styles, labels, attachments and filtered views |
| `portal_map` | Create and edit web maps: layers, popups, styles, filters, basemaps |
| `portal_arcade` | Arcade expressions: ready-made templates, a check against the layer's fields, popups, labels and Field Maps form rules |
| `portal_app` | Apps from your maps and layers: Instant Apps, Dashboards, Experience Builder, StoryMaps, Survey123, Field Maps (forms, offline settings and map areas, search, geofences), QuickCapture, Hub sites; Developer Edition widgets are starter scaffolds for the local `arcgis-exb-widget-dev` skill |
| `portal_solutions` | ArcGIS Solutions, read only: search Esri's catalogue, see what a solution would create, list what is deployed |
| `portal_groups` | Search, create, update and delete groups; add, invite and remove members |
| `portal_rest` | Any ArcGIS REST request with your sign-in |
| `portal_batch` | Up to 10 tool calls in one request, each reusing earlier results |

Deleting, bulk edits, public sharing and anything that spends credits ask for your confirmation first.

The server also offers four prompts, which MCP clients list as ready-made workflows: `publish_and_map`,
`build_dashboard`, `explore_layer` and `content_audit`.

## Installing the Experience Builder widget skill

`portal_app` with `kind: "exb_widget"` returns a starter file bundle. It does not install the bundle on your machine, implement the widget's behavior, or create an ArcGIS item. The local coding agent completes the widget using the `arcgis-exb-widget-dev` skill.

### If you cloned this repository

The complete skill is included at [`.github/skills/arcgis-exb-widget-dev/`](.github/skills/arcgis-exb-widget-dev/). Open this repository as a VS Code workspace, start a new agent chat if needed for skill discovery, and invoke `/arcgis-exb-widget-dev` with the widget requirements.

### If you only use the remote MCP

Copy the **entire** [`arcgis-exb-widget-dev` skill folder](https://github.com/Ahmed-salah-muhammed/ArcGIS_Web_MCP/tree/main/.github/skills/arcgis-exb-widget-dev) into `.github/skills/arcgis-exb-widget-dev/` in your own coding workspace. Keep its `references/`, `assets/`, and `LICENSE.txt` files; then reload the workspace or start a new agent chat and invoke `/arcgis-exb-widget-dev`. The MCP server cannot install or activate a skill on your machine.

### Complete the widget locally

1. Check the Developer Edition's `client/package.json` and use its `exb-client.version` when requesting the scaffold; the MCP cannot detect your local version.
2. Before editing, inspect nearby widgets and SDK samples that match that version.
3. Implement the requested runtime and settings behavior, manifest/config, translations, and any required map/data/action contracts; add focused tests.
4. From the Developer Edition `client/` directory, run `npm run tscheck`, then run the widget in Experience Builder and verify its configured and runtime states.

## Apps: what `portal_app` builds and what is left

Every app is written in the JSON shapes read from real items on ArcGIS Online (2026-10) or from the ArcGIS API for
Python 2.4.3, never guessed. Shapes that could not be verified were left out on purpose; they are listed below.

| App | Built for you | Still done in the app's own builder |
| --- | --- | --- |
| Dashboards | Indicators (with icons, compared with a reference such as last year), gauges, pie / bar / line charts (by date, split into stacked series, labels, target lines and bands), lists (also one row per value with totals), tables (cells coloured by condition, sorting), details, legend, text, embedded pages and images, a main map plus linked maps; tabs and three columns; category / date / number selectors in the header or a sidebar; filters on text, numbers and dates; widgets, selectors and the map filter each other; classic or executive (navy) look; header logo, link and menu; several layers (each widget and selector its own layer, filtering across layers through a shared or linked field, and by area when a polygon is selected on the map); the arrangement you choose (`arrangement`: columns, numbers on top, map focus, report, tabs) or a layout written out (`layout`: rows, columns, tabs and groups with sizes); a custom theme from a few colours (`colors`), panels with their own colours and caption, header colours or no header, a welcome window; a mobile view in the same dashboard (`mobile: true`: one column of numbers, the map and a tabbed panel, selectors in a drawer) | Scatter, histogram and other new chart types; "less than", "between" and date-range selectors; slider selectors; a fixed-value indicator target; a gauge maximum that follows the data (it is read once); location-sharing actions |
| StoryMaps | Headings, rich text (bold, italic, links), quotes, lists, images by URL, maps, embeds, video, buttons, separators, big numbers, swipe, sidecar slides, timelines; cover type, image and date; a navigation bar; six themes; published | Uploading local images (images are linked by URL, sized 400×300 until opened); map tours, galleries, audio, 360° images, tables, code; a map view per block or slide (maps open at their saved extent); custom theme colours and fonts; collections and briefings |
| Hub | A site (an Enterprise Site on a portal) of sections with background colours or images and cards: text, images, maps, embedded apps and dashboards, live statistics of a layer, search, spacers; extra pages linked from the menu; theme colours; the address registered with ArcGIS Hub (asks first) | Teams and groups, galleries and catalogs of content, events, discussions, custom domains, the footer |
| QuickCapture | A project on a feature layer: a button per value of a field, per layer, or the ones you list; titled groups, colours, shapes and sizes; photos; questions asked on press; the map shown in the app | Button images, project-level user inputs, Arcade expressions, webhooks, tracking, exclusivity groups |
| Survey123 | A web-designer draft, or a published survey from an XLSForm (form, layer, form view): 23 question types including signature, file, audio, barcode, line and polygon geometry, rank, calculate and hidden; hints, groups and pages, relevant, constraints, calculations, defaults, read-only, required messages, choice filters; every XLSForm checked by Survey123's converter before anything is saved | Repeats (related tables); external choice lists, `pulldata()` and search appearances; several languages; field lengths and types other than the defaults; a survey on an existing layer (a layer's fields make a new layer); the survey's theme, thank-you screen, schedule and webhooks; advanced options in the web-designer draft (they need `publish`) |
| Field Maps | Forms for every editable layer: input types from the fields, groups, hints, required and read-only fields, fields shown only when others meet a condition, a photo element; the Offline flag; the link that opens the map in the app (calculated, required and editable rules: `portal_arcade` action=form); offline behaviour (what is downloaded and synced, a basemap on the device); offline map areas from a bookmark, an extent or a polygon; feature search by layer and field; geofences that alert on entering or leaving a layer's features; the Use in Field Maps switch | Radio buttons, switches, barcode and text elements; refresh schedules of map areas; tasks, geofences that start or stop location sharing, tracking, layer templates |
| Instant Apps | Any template of your organization's gallery; its own settings listed (`action=templates` with a template) and the options checked against them; light or dark theme | Brand colours (custom theme); deep checks of object settings (positions, search sources); content a template needs beyond one web map (Compare: two maps, Attachment Viewer: attachments...) |
| Experience Builder | Apps built from a list of widgets on a grid page with a header (side-by-side panels, stacked panels and tabs, each with a title bar): map, legend, layer list, basemap gallery, tables, bar / line / pie and donut charts, lists of feature cards, filters (preset, or asking for a value, a date range or a minimum), live numbers (count, sum, min, max), feature details, text, images and embedded pages, each bound to a layer of the web map; selecting in tables and lists zooms the map, selecting in charts filters the map, tables and lists; five themes and a brand colour. Or one of 50 templates from Esri with the web map bound to its map widgets. For Developer Edition: custom widgets in Esri's widget layout (manifest, config, runtime and settings components, translations) working with a layer, a map or both, with the steps to run them | Several pages, sections and views; widgets beyond those listed (query, select, edit, bookmarks, near me, analysis...); averages in numbers; layers that are not in the web map; template widgets other than maps (they get their layers in the builder) |

## Development

You need [Node.js](https://nodejs.org) 22 or newer, a Cloudflare account, and OAuth 2.0 credentials from ArcGIS
(an app in your ArcGIS content). Add these redirect URLs to the credentials: `http://localhost:8788/callback` for
local runs, and `https://<your worker>/callback` for the deployed server.

```bash
npm ci
cp .dev.vars.example .dev.vars   # then fill in the values
npm run dev                      # http://localhost:8788/ (documentation), MCP at http://localhost:8788/mcp
```

Before you push:

```bash
npm run type-check
npm test                         # no network or ArcGIS account needed
```

GitHub Actions runs both on every push to `main` and every pull request.

Deploy (the first deploy creates the KV namespace):

```bash
npx wrangler deploy --secrets-file .dev.vars
```

Settings in `wrangler.jsonc` (`vars`):

| Variable | What it does |
| --- | --- |
| `ARCGIS_PORTAL_URL` | ArcGIS Online by default; an Enterprise portal works too, e.g. `https://gis.example.com/portal` |
| `ARCGIS_EXTRA_HOSTS` | Extra hosts allowed to receive the user's token (e.g. federated servers or a geocoder on another host) |
| `MAX_SUBREQUESTS` | Requests to ArcGIS one tool call may make: 50 on Cloudflare's free plan, more on a paid plan |
| `STRUCTURED_CONTENT` | `"true"` also returns every tool result as `structuredContent` next to its JSON text; off by default, because a client that passes both to the model doubles what each result costs |
| `CONTACT_FROM` | Sender of the contact form's emails |

`ratelimits` in `wrangler.jsonc` caps each signed-in user at 120 MCP requests a minute (one tool call is one
request); change `limit`, or remove the block to turn the cap off.

Every tool call writes one line to the Worker's logs (`npx wrangler tail`, or Workers Logs in the dashboard) with the
tool, the action, whether it worked, how long it took and how many requests it made to ArcGIS. Arguments are never
logged.

A fork changes `name` and removes the KV `id` in `wrangler.jsonc`; without a contact form, it also removes
`RESEND_API_KEY` and `CONTACT_TO` from `secrets.required`.

Each tool is a folder in `src/tools/`: `index.ts` defines it (name, description, input schema) and `handler.ts`
does the work; code several tools share is in `src/tools/shared/`. Every tool and action must also be described in
`src/pages/docs.ts`; a test checks that.

The full guide: [docs/ArcGIS-Web-MCP-Documentation.docx](docs/ArcGIS-Web-MCP-Documentation.docx).

---

Developed by [Ahmed Salah Muhammed](https://ahmedsalah-portfolio.vercel.app/), Full Stack Developer · GIS Developer
