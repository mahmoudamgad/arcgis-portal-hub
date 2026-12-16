/**
 * The host allowlist on a federated portal: the portal's hosted layers live on its hosting server, which is a
 * different host from the portal URL. Those are trusted (the portal says so), a stranger is still refused.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArcGISError } from "../src/arcgis";
import { makeCtx } from "../src/tools/shared/context";
import { TrustedHosts } from "../src/tools/shared/hosts";
import { getItem } from "../src/tools/shared/lookup";
import { props as baseProps, ID } from "./helpers";

const PORTAL = "https://gis-stg.example.com/portal";
const PORTAL_REST = `${PORTAL}/sharing/rest`;
const HOSTING = "https://gis-web-stg.example.com/arcgis/rest/services/pts/FeatureServer";
const ITEM_SERVICE = "https://gis-data.example.com/arcgis/rest/services/roads/FeatureServer";

/** A portal that names its owning system and its federated servers, the way an Enterprise portal does. */
function stubPortal(opts: { owningSystem?: string; servers?: string[]; itemUrl?: string } = {}) {
	const seen: { url: string; token: string | null }[] = [];
	const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200,
		headers: { "content-type": "application/json" } });
	vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
		const text = String(url);
		seen.push({ url: text, token: new URLSearchParams(String(init?.body ?? "")).get("token") });
		if (text === `${PORTAL_REST}/info`) return json({ authInfo: { owningSystemUrl: opts.owningSystem } });
		if (text === `${PORTAL_REST}/portals/self/servers`) return json({ servers: (opts.servers ?? []).map((s) => ({ serverUrl: s })) });
		if (text === `${PORTAL_REST}/content/items/${ID}`) return json({ id: ID, type: "Feature Service", url: opts.itemUrl });
		if (text === HOSTING) return json({ layers: [{ id: 0, name: "pts" }], tables: [] });
		return json({ ok: true });
	});
	return seen;
}

/** Fresh props per test: the session remembers learned hosts on them, which is the point. */
const portalProps = () => ({ ...baseProps, portal: PORTAL, accessToken: "ACCESS-TOKEN-XYZ" });

afterEach(() => vi.unstubAllGlobals());

describe("federated hosts", () => {
	it("trusts the owning system's hosting server, and calls it with the token", async () => {
		const seen = stubPortal({ owningSystem: "https://gis-web-stg.example.com/arcgis" });
		const props = portalProps();
		const ctx = makeCtx(props, [], 50);
		await ctx.ensureAllowed(HOSTING); // this used to throw host_not_allowed
		await ctx.request(HOSTING);
		const call = seen.find((s) => s.url === HOSTING);
		expect(call?.token).toBe("ACCESS-TOKEN-XYZ");
		expect(ctx.hosts.allows(HOSTING)).toBe(true);
	});

	it("trusts the federated servers the portal lists", async () => {
		stubPortal({ servers: ["https://gis-web-stg.example.com/arcgis/rest/services"] });
		const props = portalProps();
		const ctx = makeCtx(props, [], 50);
		await ctx.ensureAllowed(HOSTING);
		expect(ctx.hosts.list()).toContain("gis-web-stg.example.com");
	});

	it("still refuses a stranger, names it, and sends nothing there", async () => {
		const seen = stubPortal({ owningSystem: "https://gis-web-stg.example.com/arcgis" });
		const props = portalProps();
		const ctx = makeCtx(props, [], 50);
		const refused = await ctx.ensureAllowed("https://evil.example.com/arcgis/rest/services/x/FeatureServer")
			.catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(ArcGISError);
		expect((refused as ArcGISError).code).toBe("host_not_allowed");
		expect((refused as ArcGISError).message).toContain("evil.example.com");
		expect((refused as ArcGISError).message).toContain("gis-web-stg.example.com"); // says what IS trusted
		expect(seen.some((s) => s.url.includes("evil.example.com"))).toBe(false);
	});

	it("does not trust the service host an item names: an item's url is data, not permission", async () => {
		stubPortal({ itemUrl: ITEM_SERVICE });
		const props = portalProps();
		const ctx = makeCtx(props, [], 50);
		expect(ctx.hosts.allows(ITEM_SERVICE)).toBe(false);
		await getItem(ctx, ID);
		// any public item can point its url at any host: trusting it would send this session's token there
		expect(ctx.hosts.allows(ITEM_SERVICE)).toBe(false);
		expect(props.trustedHosts ?? []).not.toContain("gis-data.example.com");
		await expect(ctx.ensureAllowed(ITEM_SERVICE)).rejects.toMatchObject({ code: "host_not_allowed" });
	});

	it("learns only once, so a session pays for it a single time", async () => {
		const seen = stubPortal({ owningSystem: "https://gis-web-stg.example.com/arcgis" });
		const props = portalProps();
		const ctx = makeCtx(props, [], 50);
		await ctx.ensureAllowed(HOSTING);
		await ctx.ensureAllowed(HOSTING);
		expect(seen.filter((s) => s.url.endsWith("/info"))).toHaveLength(1);
	});
});

describe("the ArcGIS Online wildcard, by platform", () => {
	const AGOL = "https://www.arcgis.com";
	const SHARED = "https://services1.arcgis.com/ORG/arcgis/rest/services/pts/FeatureServer/0/query";
	const agolProps = () => ({ ...baseProps, portal: AGOL, accessToken: "ACCESS-TOKEN-XYZ", isPortal: false });
	const enterpriseProps = () => ({ ...baseProps, portal: PORTAL, accessToken: "ACCESS-TOKEN-XYZ", isPortal: true });

	/** Every call the session made, with the token it carried. */
	function stubService() {
		const seen: { url: string; token: string | null }[] = [];
		vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
			const token = new URLSearchParams(String(init?.body ?? "")).get("token");
			seen.push({ url: String(url), token });
			return new Response(JSON.stringify({ features: [] }), { status: 200, headers: { "content-type": "application/json" } });
		});
		return seen;
	}

	it("sends the token to services*.arcgis.com on ArcGIS Online: that is the org's own service host there", async () => {
		const seen = stubService();
		const ctx = makeCtx(agolProps(), [], 50);
		await ctx.request(SHARED);
		expect(seen).toHaveLength(1);
		expect(seen[0].token).toBe("ACCESS-TOKEN-XYZ");
		expect(ctx.hosts.allowsToken(SHARED)).toBe(true);
	});

	it("still reaches an ArcGIS Online host without a token, so a public service needs no sign-in", async () => {
		const seen = stubService();
		const ctx = makeCtx(agolProps(), [], 50);
		expect(ctx.publicPost).toBeDefined();
		await ctx.publicPost!(SHARED, { where: "1=1" });
		expect(seen[0].token).toBeNull();
	});

	it("refuses another org's service host on an Enterprise portal, and names the host and the way to allow it", async () => {
		const seen = stubService();
		const ctx = makeCtx(enterpriseProps(), [], 50);
		const refused = await ctx.request(SHARED).catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(ArcGISError);
		// the wildcard is an ArcGIS Online fact: an Enterprise portal never reaches another org's hosted services at all
		expect((refused as ArcGISError).code).toBe("host_not_allowed");
		expect((refused as ArcGISError).message).toContain("services1.arcgis.com");
		expect((refused as ArcGISError).message).toContain("ARCGIS_EXTRA_HOSTS");
		// nothing was sent there at all: the two calls in `seen` are the portal's own /info and server list
		expect(seen.filter((s) => s.url.includes("services1.arcgis.com"))).toHaveLength(0);
	});

	it("decides the wildcard by platform in one place, so the two rules cannot drift", () => {
		const agol = new TrustedHosts("https://www.arcgis.com", [], [], true);
		const enterprise = new TrustedHosts(PORTAL, [], [], false);
		expect(agol.allowsToken(SHARED)).toBe(true);
		expect(agol.allowsToken("https://services-eu.arcgis.com/x")).toBe(true);
		expect(enterprise.allowsToken(SHARED)).toBe(false); // not the portal's, and not named by it
		expect(enterprise.allowsToken(`${PORTAL_REST}/content/items/${ID}`)).toBe(true); // the portal itself, always
	});

	it("sends it on Enterprise once the host is an extra host, or the portal's own service host", async () => {
		const seen = stubService();
		await makeCtx(enterpriseProps(), ["services1.arcgis.com"], 50).request(SHARED);
		expect(seen[0].token).toBe("ACCESS-TOKEN-XYZ");
	});
});

/**
 * ARCGIS_ALLOW_HTTP=1 is an explicit allowlist, not a switch that turns the check off: the portal is served over
 * plain http, so http has to reach the portal's own host and the hosts the operator listed - and nothing else.
 * Before this, the flag let the portal sign in and then refused every call with host_not_allowed.
 */
describe("a lab portal on plain http", () => {
	const LAB = "http://gis-lab.example.com/portal";
	const LAB_SERVICE = "http://gis-lab.example.com/arcgis/rest/services/pts/FeatureServer/0";
	const labProps = (allowHttp: boolean) => ({ ...baseProps, portal: LAB, isPortal: true,
		accessToken: "ACCESS-TOKEN-XYZ", allowHttp });

	/** Every call the session made, with the token it carried. */
	function stubLab() {
		const seen: { url: string; token: string | null }[] = [];
		vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
			seen.push({ url: String(url), token: new URLSearchParams(String(init?.body ?? "")).get("token") });
			return new Response(JSON.stringify({ features: [] }), { status: 200,
				headers: { "content-type": "application/json" } });
		});
		return seen;
	}

	it("works end to end on the portal's own host when the operator allowed plain http", async () => {
		const seen = stubLab();
		const ctx = makeCtx(labProps(true), [], 50);
		await ctx.ensureAllowed(LAB_SERVICE); // this used to throw host_not_allowed after a successful sign-in
		await ctx.request(LAB_SERVICE);
		expect(seen).toHaveLength(1);
		expect(seen[0].url).toBe(LAB_SERVICE);
		expect(seen[0].token).toBe("ACCESS-TOKEN-XYZ");
		expect(ctx.hosts.allowsToken(LAB_SERVICE)).toBe(true);
	});

	it("refuses the same host when the flag is off", async () => {
		const seen = stubLab();
		const ctx = makeCtx(labProps(false), [], 50);
		await expect(ctx.ensureAllowed(LAB_SERVICE)).rejects.toMatchObject({ code: "host_not_allowed" });
		expect(seen).toHaveLength(0);
	});

	it("still refuses a host that is not on the list, over http as over https", async () => {
		const seen = stubLab();
		const ctx = makeCtx(labProps(true), ["maps.example.com"], 50);
		const refused = await ctx.ensureAllowed("http://evil.example.com/arcgis/rest/services/x/FeatureServer")
			.catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(ArcGISError);
		expect((refused as ArcGISError).code).toBe("host_not_allowed");
		expect((refused as ArcGISError).message).toContain("plain http"); // says why http alone does not get it in
		expect(seen.some((s) => s.url.includes("evil.example.com"))).toBe(false);
		// a listed extra host is allowed over http; the stranger is not
		await expect(ctx.ensureAllowed("http://maps.example.com/arcgis/rest/services/x/FeatureServer")).resolves.toBeUndefined();
	});
});
