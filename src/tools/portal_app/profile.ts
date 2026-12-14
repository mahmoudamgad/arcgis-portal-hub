/**
 * One profile of the portal this session is talking to, read once and used by every app builder, so no widget or item
 * carries a version number that was picked for a different deployment.
 *
 * What it reads (all of it from the portal itself):
 *  - /portals/self: currentVersion, urlKey, owningSystemUrl, and whether it is an Enterprise portal
 *  - the Dashboards app: its `assets/nickel-<build>.js` bundle and the `buildVersion` inside it
 *  - the Experience Builder app: its page, config.json, manifest.json and a versioned script name
 *
 * When a version cannot be read, the portal's own currentVersion picks a row from the compatibility table below, and the
 * value is marked `estimated` with the reason, so a caller can see it was derived rather than read.
 */
import type { Ctx } from "../shared/context";
import { ArcGISError, sharingUrl } from "../../arcgis";
import { portalDashboardsVersion, chartConfigVersion } from "./dashboard";
import { portalExbVersion } from "./exb-build";

/** What the builders need to know about one portal. */
export type PortalProfile = {
	/** /portals/self currentVersion, e.g. "11.5" (Enterprise) or "2026.3" / "2025.1" (ArcGIS Online style). */
	version: string | null;
	/** currentVersion exactly as /portals/self reports it: "2025.1" on this portal, whatever it means. */
	self_version: string | null;
	/** The Enterprise release the table paired it with, when one was found. */
	enterprise: string | null;
	/** Why the pairing used the Dashboards build instead of currentVersion, when it did. */
	version_note?: string;
	urlKey: string | null;
	owningSystemUrl: string | null;
	host: string;
	isPortal: boolean;
	/** The Dashboards build the item is written in. */
	dashboards: { version: string; source: string; estimated: boolean };
	/** The chart schema that build carries: always one the portal's own Dashboards lists. */
	chart: { version: string; estimated: boolean; versions?: string[]; /** the schema derived for the build, when the list did not carry it */ substituted?: string };
	/** The Experience Builder version the app and its widgets are written in. */
	exb: { version: string; source: string; estimated: boolean };
	source: string[];
	/** Every field this profile answers: its value, where it came from, and whether it was read or estimated. */
	fields: Record<string, FieldInfo>;
	/** The fields still estimated, each with its reason, so no round of testing has to find them one by one. */
	estimated: { field: string; value: unknown; reason: string }[];
};

/** One answered field: what it is, where it came from, and whether that was a read or an estimate. */
export type FieldInfo = { value: unknown; source: string; estimated: boolean; reason?: string };

/**
 * The compatibility table: an ArcGIS Enterprise release -> the Dashboards build it ships and the Experience Builder
 * version that matches it. Enterprise -> ExB is Esri's published pairing (developers.arcgis.com/experience-builder/
 * guide/release-versions: 11.5 -> 1.17, 12.0 -> 1.18, 12.1 -> 1.20, 12.2 -> 1.21). The Dashboards builds are the ones
 * those deployments report (11.5 reports 4.32.0); the rows are extended as portals report theirs.
 */
export const PORTAL_MATRIX: { enterprise: string; dashboards: string; exb: string }[] = [
	{ enterprise: "10.9.1", dashboards: "4.20", exb: "1.5.0" },
	{ enterprise: "11.0", dashboards: "4.22", exb: "1.8.0" },
	{ enterprise: "11.1", dashboards: "4.24", exb: "1.10.0" },
	{ enterprise: "11.2", dashboards: "4.26", exb: "1.12.0" },
	{ enterprise: "11.3", dashboards: "4.28", exb: "1.14.0" },
	{ enterprise: "11.4", dashboards: "4.30", exb: "1.15.0" },
	{ enterprise: "11.5", dashboards: "4.32", exb: "1.17.0" },
	{ enterprise: "12.0", dashboards: "5.0", exb: "1.18.0" },
	{ enterprise: "12.1", dashboards: "5.0", exb: "1.20.0" },
	{ enterprise: "12.2", dashboards: "5.1", exb: "1.21.0" },
];

/** ArcGIS Online is not on the Enterprise scale: its builders are current. */
const ONLINE = { dashboards: "5.1.0", exb: "1.21.0" };

function numeric(v: string): number[] {
	return String(v).split(".").map((n) => n.replace(/\D.*$/, "").trim()).filter((n) => n !== "").map(Number)
		.filter((n) => Number.isFinite(n));
}

/** The row whose Enterprise version is nearest to `version` (the newest at or below it when there is one). */
export function nearestRow(version: string | null): { row: (typeof PORTAL_MATRIX)[number]; exact: boolean } | null {
	const parts = numeric(String(version ?? ""));
	if (!parts.length) return null;
	const key = parts[0] * 100 + (parts[1] ?? 0);
	let best = PORTAL_MATRIX[0];
	let exact = false;
	for (const row of PORTAL_MATRIX) {
		const r = numeric(row.enterprise);
		const rk = r[0] * 100 + (r[1] ?? 0);
		if (rk === key) return { row, exact: true };
		if (rk <= key) best = row;
	}
	return { row: best, exact: false };
}

/**
 * The table row whose Dashboards build is `build` ("4.32.0" -> the 11.5 row): the way back from an app build to the
 * release, used when currentVersion is not an Enterprise version.
 */
export function rowForDashboards(build: string | null): { row: (typeof PORTAL_MATRIX)[number]; exact: boolean } | null {
	const parts = numeric(String(build ?? ""));
	if (parts.length < 2) return null;
	const key = `${parts[0]}.${parts[1]}`;
	const row = PORTAL_MATRIX.find((r) => numeric(r.dashboards).slice(0, 2).join(".") === key);
	return row ? { row, exact: true } : null;
}

/** "4.32" -> "4.32.0" so a version always has three parts. */
const three = (v: string) => (String(v).split(".").length >= 3 ? String(v) : `${v}.0`);

/** One profile per tool call: a build reads it once, however many widgets it writes. */
const BUILT = new WeakMap<Ctx, Promise<PortalProfile>>();

/** Builds the profile for this call (the same call asking twice gets the same answer). */
export async function portalProfile(ctx: Ctx): Promise<PortalProfile> {
	const hit = BUILT.get(ctx);
	if (hit) return hit;
	const built = readProfile(ctx);
	BUILT.set(ctx, built);
	return built;
}

async function readProfile(ctx: Ctx): Promise<PortalProfile> {
	const source: string[] = [];
	let self: any = null;
	try {
		self = await ctx.request(`${sharingUrl(ctx.props.portal)}/portals/self`);
		source.push("portals/self");
	} catch {
		/* an account that cannot read it: the versions below still answer */
	}
	const fields: Record<string, FieldInfo> = {};
	const put = <T>(name: string, value: T, src: string, estimated: boolean, reason?: string): T => {
		fields[name] = { value, source: src, estimated, ...(estimated && reason ? { reason } : {}) };
		return value;
	};
	const selfVersion = self?.currentVersion ? String(self.currentVersion) : null;
	// portals/self may leave owningSystemUrl out; <portal>/sharing/rest/info carries it too
	let owningSystemUrl = self?.owningSystemUrl ? String(self.owningSystemUrl) : null;
	let owningSource = "portals/self owningSystemUrl";
	if (!owningSystemUrl) {
		const info = await readJson(ctx, `${sharingUrl(ctx.props.portal)}/info`);
		if (info?.owningSystemUrl) {
			owningSystemUrl = String(info.owningSystemUrl);
			owningSource = "sharing/rest/info owningSystemUrl";
			source.push(`${sharingUrl(ctx.props.portal)}/info`);
		}
	}
	// the Enterprise release: the documented rest/info first, then currentVersion when it is an Enterprise version
	const rest = await portalRestInfo(ctx, owningSystemUrl, self);
	if (rest.version) source.push(rest.source);
	const selfParts = numeric(String(selfVersion ?? ""));
	const selfIsEnterprise = selfParts.length > 0 && selfParts[0] <= 30;
	const version = rest.version ?? (selfIsEnterprise ? selfVersion : null);
	const isPortal = Boolean(self?.isPortal ?? ctx.props.isPortal);
	const liveBuild = await portalDashboardsVersion(ctx);
	const host = (() => {
		try {
			return new URL(ctx.props.portal).hostname.toLowerCase();
		} catch {
			return ctx.props.portal;
		}
	})();

	// Dashboards: what the app's own bundle says, else the table, else the newest row
	const live = liveBuild;
	if (live.version) source.push(live.source);
	// A "2025.1" currentVersion is ArcGIS Online's marketing number, not an Enterprise release: pairing it against the
	// Enterprise table picked the newest row (12.2) for an 11.5 portal. The Dashboards build names the release instead.
	if (rest.version) put("version", version, rest.source, false);
	else if (selfIsEnterprise) put("version", version, "portals/self currentVersion", false);
	else put("version", null, "no Enterprise release readable", true,
		`portals/self reports '${selfVersion ?? "nothing"}' (not an Enterprise release) and no rest/info answered`);
	const row = nearestRow(version) ?? rowForDashboards(live.version);
	const versionNote = version || !selfVersion ? undefined
		: row ? `currentVersion '${selfVersion}' is not an Enterprise release; the Dashboards build ${live.version ?? "?"} pairs with ${row.row.enterprise}`
			: `currentVersion '${selfVersion}' is not an Enterprise release and the Dashboards build did not name one`;
	const enterprise = put("enterprise", row?.row.enterprise ?? null, row ? `compatibility table for ${row.row.enterprise}` : "no release readable",
		!row, !row ? "no Enterprise release and no Dashboards build to pair" : undefined);
	put("self_version", selfVersion, "portals/self currentVersion", !selfVersion,
		!selfVersion ? "portals/self did not answer" : undefined);
	// portals/self may answer and still leave a field out (an Enterprise portal without a urlKey): say which it was
	const missing = (field: string) => (self ? `portals/self answered but carries no ${field}` : "portals/self did not answer");
	put("urlKey", self?.urlKey ? String(self.urlKey) : null, "portals/self urlKey", !self?.urlKey,
		!self?.urlKey ? missing("urlKey") : undefined);
	put("owningSystemUrl", owningSystemUrl, owningSource, !owningSystemUrl,
		!owningSystemUrl ? missing("owningSystemUrl") : undefined);
	put("isPortal", isPortal, self?.isPortal === undefined ? "the tool's own configuration (isPortal)" : "portals/self isPortal",
		self?.isPortal === undefined, self?.isPortal === undefined ? "portals/self did not answer; the configured kind is used" : undefined);
	const dashboards = live.version
		? { version: live.version, source: live.source, estimated: false }
		: row ? { version: three(row.row.dashboards), source: `compatibility table for ${row.row.enterprise}`, estimated: true }
			: { version: ONLINE.dashboards, source: "no portal version: the current Dashboards build", estimated: true };
	put("dashboards.version", dashboards.version, dashboards.source, dashboards.estimated,
		dashboards.estimated ? "the Dashboards app did not name its build; the pairing table supplied it" : undefined);

	// Experience Builder: what the builder says, else the table
	const exbLive = await portalExbVersion(ctx);
	if (!exbLive.source.includes("no version at")) source.push(exbLive.source);
	const exb = exbLive.source.includes("no version at")
		? row ? { version: three(row.row.exb), source: `compatibility table for ${row.row.enterprise}`, estimated: !row.exact }
			: { version: ONLINE.exb, source: "no portal version: the current Experience Builder", estimated: true }
		: { version: exbLive.version, source: exbLive.source, estimated: false };
	put("exb.version", exb.version, exb.source, exb.estimated,
		exb.estimated ? "the Experience Builder app did not name its version; the pairing table supplied it" : undefined);

	// the chart schema the portal's Dashboards actually knows: its bundle lists chartConfigVersions, newest last
	const known = await portalChartVersions(ctx);
	if (known.versions.length) source.push(known.source);
	const wanted = live.version ? chartConfigVersion(live.version) : row ? chartConfigVersion(dashboards.version) : "25.1.0";
	const newest = known.versions.length ? known.versions[known.versions.length - 1] : null;
	// never write a schema the portal does not list: an unknown one is what makes every chart say "Can't access data"
	// a version the portal's list does not carry is never written: the newest it lists is (a substitution, not an estimate)
	// a build whose schema is unknown (a 4.x build that is not in the known-builds table) leaves it empty, and a chart
	// built on it is refused rather than written with a schema that build never uses
	const chart: PortalProfile["chart"] = newest
		? { version: wanted && known.versions.includes(wanted) ? wanted : newest, estimated: false, versions: known.versions,
			...(wanted && !known.versions.includes(wanted) ? { substituted: wanted } : {}) }
		: { version: wanted ?? "", estimated: true };
	put("chart.version", chart.version, newest ? known.source : "no chartConfigVersions readable", chart.estimated,
		!newest ? "the Dashboards bundle did not list chartConfigVersions; the schema was derived from the build"
			: chart.substituted ? `the portal's list does not carry ${wanted}; the newest it lists (${newest}) is written` : undefined);
	put("host", host, "the portal address the tool was configured with", false);

	const estimated = Object.entries(fields).filter(([, f]) => f.estimated)
		.map(([field, f]) => ({ field, value: f.value, reason: f.reason ?? "estimated" }));
	return { version, self_version: selfVersion, enterprise, ...(versionNote ? { version_note: versionNote } : {}),
		urlKey: self?.urlKey ? String(self.urlKey) : null,
		owningSystemUrl, host, isPortal,
		dashboards, chart, exb, source: [...new Set(source)], fields, estimated };
}

/**
 * The Enterprise release, from the documented REST endpoint: `<owningSystemUrl>/rest/info` answers `currentVersion`
 * ("11.5"). It is the portal's own services root, so it names the release the deployment runs, not a marketing version.
 */
export async function portalRestInfo(ctx: Ctx, owningSystemUrl: string | null, self?: any): Promise<{ version: string | null; source: string }> {
	const tried: string[] = [];
	// The portal's own <portal>/rest/info is the Web Adaptor's HTML error page: the release comes from the hosting
	// (federated) server, whose REST root is named by the helper services the portal hands out.
	const fromHelpers = Object.values(self?.helperServices ?? {}).flatMap((service: any) => [service?.url, service?.geometryService])
		.filter((u): u is string => typeof u === "string" && /\/rest\/services\//i.test(u))
		.map((u) => `${u.split(/\/rest\/services\//i)[0]}/rest/info`);
	const candidates = [...new Set([
		...fromHelpers,
		...(() => {
			try {
				const origin = new URL(ctx.props.portal).origin;
				return [`${origin}/server/rest/info`, `${origin}/arcgis/rest/info`];
			} catch {
				return [];
			}
		})(),
		...(owningSystemUrl ? [`${owningSystemUrl.replace(/\/+$/, "")}/rest/info`] : []),
	])];
	for (const url of candidates) {
		tried.push(url);
		const body = await readJson(ctx, url);
		const version = body?.currentVersion ? String(body.currentVersion) : null;
		if (version) return { version, source: url };
	}
	return { version: null, source: `no currentVersion at ${tried.join(", ") || "any rest/info"}` };
}

/** A page the portal answers as JSON (an HTML error page counts as nothing). */
async function readJson(ctx: Ctx, url: string): Promise<any | null> {
	const text = await readPageText(ctx, url);
	if (!text.trim()) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/**
 * The chart schemas the portal's Dashboards knows, from its own bundle: the dashboards page loads chunk files and one of
 * them carries `chartConfigVersions: ["17.2.1", "18.0.0", "18.1.0"]`. The newest entry is the one to write; a schema
 * outside the list is what an older Dashboards rejects with "Can't access data" on every chart.
 */
export async function portalChartVersions(ctx: Ctx): Promise<{ versions: string[]; source: string }> {
	const root = `${ctx.props.portal.replace(/\/+$/, "")}/apps/dashboards/`;
	let index = "";
	for (const page of [root, `${root}index.html`]) {
		index = await readPageText(ctx, page);
		if (index) break;
	}
	const named = [...new Set([...index.matchAll(/(?:assets\/)?((?:chunk|nickel|main)[A-Za-z0-9._-]*\.js)/g)].map((m) => m[1]))];
	for (const script of named) {
		const hit = await chartVersionsIn(ctx, root, script);
		if (hit) return hit;
	}
	// the page names a few scripts and the app loads the rest of its chunks from inside them: follow the chunk names
	// those name, and also try every chunk name any of them mentions
	const seen = new Set(named);
	const queue: string[] = [];
	for (const script of named.slice(0, 8)) {
		const text = await readPageText(ctx, new URL(`assets/${script}`, root).href);
		for (const m of text.matchAll(/(chunk\.[A-Za-z0-9._-]*\d[A-Za-z0-9._-]*\.js)/g)) {
			if (!seen.has(m[1])) {
				seen.add(m[1]);
				queue.push(m[1]);
			}
		}
	}
	for (const chunk of queue.slice(0, 24)) {
		const hit = await chartVersionsIn(ctx, root, chunk);
		if (hit) return hit;
	}
	return { versions: [], source: `${root} lists no chartConfigVersions` };
}

async function chartVersionsIn(ctx: Ctx, root: string, script: string): Promise<{ versions: string[]; source: string } | null> {
	const url = new URL(`assets/${script}`, root).href;
	const versions = chartVersionsOf(await readPageText(ctx, url));
	return versions.length ? { versions, source: url } : null;
}

const VERSION = /["'](\d+\.\d+(?:\.\d+)?)["']/g;

/**
 * The chart schemas a Dashboards bundle lists. The bundle is minified: the array is usually exported under the name
 * (`export{Na as chartConfigVersions}`) rather than written as `chartConfigVersions: [...]`, so both shapes are read.
 */
export function chartVersionsOf(text: string): string[] {
	const arrayOf = (name: string) => {
		const escaped = name.replace(/\$/g, "\\$");
		const arr = new RegExp(`(?:^|[^\\w$.])${escaped}\\s*=\\s*\\[([^\\]]*)\\]`).exec(text);
		return arr ? [...arr[1].matchAll(VERSION)].map((m) => m[1]) : [];
	};
	const direct = /chartConfigVersions["']?\s*[:=]\s*\[([^\]]*)\]/i.exec(text);
	if (direct) {
		const v = [...direct[1].matchAll(VERSION)].map((m) => m[1]);
		if (v.length) return v;
	}
	// the shapes a bundle really uses: `chartConfigVersions:()=>Na` (a getter over a local), or
	// `export{Na as chartConfigVersions}`; the array itself is written `Na=["1.0.0", ...]`
	const getter = /chartConfigVersions\s*[:=]\s*\(\s*\)\s*=>\s*([A-Za-z_$][\w$]*)/i.exec(text);
	if (getter) {
		const v = arrayOf(getter[1]);
		if (v.length) return v;
	}
	const alias = /([A-Za-z_$][\w$]*)\s+as\s+chartConfigVersions/.exec(text);
	if (alias) {
		const v = arrayOf(alias[1]);
		if (v.length) return v;
	}
	return [];
}

/** A page of the portal's own apps as text (the HTML when it is not JSON). */
async function readPageText(ctx: Ctx, url: string): Promise<string> {
	try {
		const body = await (ctx.publicGet ?? ctx.request)(url);
		return typeof body === "string" ? body : JSON.stringify(body);
	} catch (e) {
		if (e instanceof ArcGISError && typeof e.body === "string") return e.body;
		return "";
	}
}

/** The block every app response carries: which versions were used, and which of them were derived rather than read. */
export function portalProfileBlock(p: PortalProfile) {
	return {
		version: p.version, self_version: p.self_version, urlKey: p.urlKey, host: p.host,
		...(p.enterprise ? { enterprise: p.enterprise } : {}),
		...(p.version_note ? { version_note: p.version_note } : {}),
		// every field with its source, and the ones still estimated listed out: nothing is guessed without saying so
		fields: p.fields,
		estimated: p.estimated,
		dashboards: { version: p.dashboards.version, estimated: p.dashboards.estimated, source: p.dashboards.source },
		exb: { version: p.exb.version, estimated: p.exb.estimated, source: p.exb.source },
		chart: { version: p.chart.version, estimated: p.chart.estimated,
			...(p.chart.versions?.length ? { known: p.chart.versions } : {}),
			...(p.chart.substituted ? { substituted: p.chart.substituted } : {}) },
		source: p.source,
		...(p.dashboards.estimated || p.exb.estimated || p.chart.estimated
			? { note: "An estimated version was derived from the portal's currentVersion, not read from the app: it is the "
				+ "nearest known pairing. Open the app once in its builder to confirm it accepts the item." }
			: {}),
	};
}
