/**
 * The host allowlist on a federated portal: the portal's hosted layers live on its hosting server, which is a
 * different host from the portal URL. Those are trusted (the portal says so), a stranger is still refused.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArcGISError } from "../src/arcgis";
import { makeCtx } from "../src/tools/shared/context";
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

	it("trusts the service host of an item read from this portal", async () => {
		stubPortal({ itemUrl: ITEM_SERVICE });
		const props = portalProps();
		const ctx = makeCtx(props, [], 50);
		expect(ctx.hosts.allows(ITEM_SERVICE)).toBe(false);
		await getItem(ctx, ID);
		expect(ctx.hosts.allows(ITEM_SERVICE)).toBe(true);
		expect(props.trustedHosts).toContain("gis-data.example.com"); // remembered for the next call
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
