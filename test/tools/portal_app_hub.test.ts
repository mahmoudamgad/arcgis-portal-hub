import { afterEach, describe, expect, it, vi } from "vitest";
import { hubApi } from "../../src/arcgis";
import { HUB_API, makeCtx } from "../../src/tools/shared/context";
import { app } from "../../src/tools/portal_app/handler";
import { section, slugify } from "../../src/tools/portal_app/hub";
import { fakeCtx, ID, ID2, props, silence, SVC, USER } from "../helpers";

// The request sequence is @esri/hub-common 31.0.0's createSite (the Hub app's own library); the item and data shapes
// are those of 52 public Hub sites and 50 pages read from ArcGIS Online in 2026-12. See hub.ts.
const NEW = "d".repeat(32);
const PAGE = "e".repeat(32);
const MAP = "c".repeat(32);
const HOST = "parks-acme.hub.arcgis.com";
const SELF = { id: "ORG123", name: "Acme City", urlKey: "Acme", defaultBasemap: { title: "Topographic", baseMapLayers: [{ id: "b" }] },
	defaultExtent: { xmin: 1, ymin: 2, xmax: 3, ymax: 4, spatialReference: { wkid: 102100 } } };

function setup(routes: Record<string, (p: Record<string, unknown>) => unknown> = {}, p = props) {
	silence();
	let pages = 0;
	return fakeCtx({
		"/portals/self": () => SELF,
		[`${USER}/addItem`]: (params) => (params.type === "Hub Page" || params.type === "Site Page" ? { id: pages++ ? "f".repeat(32) : PAGE, success: true } : { id: NEW, success: true }),
		[`${USER}/items/${NEW}/update`]: () => ({ success: true }),
		[`${USER}/items/${NEW}/delete`]: () => ({ success: true }),
		[`${USER}/items/${PAGE}/delete`]: () => ({ success: true }),
		[`/content/items/${NEW}`]: () => ({ id: NEW, title: "Parks", type: "Hub Site Application", owner: "jdoe_gis", url: `https://${HOST}` }),
		[`/content/items/${MAP}`]: () => ({ id: MAP, title: "Parks map", type: "Web Map" }),
		[`/content/items/${ID2}`]: () => ({ id: ID2, title: "Parks dashboard", type: "Dashboard" }),
		[`/content/items/${ID}`]: () => ({ id: ID, title: "City parks", type: "Feature Service", url: SVC }),
		[SVC]: () => ({ layers: [{ id: 0, name: "Parks", geometryType: "esriGeometryPolygon" }] }),
		[`${SVC}/0`]: () => ({ name: "Parks", objectIdField: "OBJECTID", fields: [{ name: "OBJECTID", type: "esriFieldTypeOID" }, { name: "AREA_HA", type: "esriFieldTypeDouble" }] }),
		"POST /domains": () => ({ status: 200, body: { id: "9001", hostname: HOST, clientKey: "CLIENT-KEY-1", siteId: NEW } }),
		"DELETE /domains": () => ({ status: 200, body: null }),
		...routes,
	}, p);
}
const dataOf = (calls: any[], suffix: string, last = false) => {
	const hits = calls.filter((c) => c.url.endsWith(suffix));
	return JSON.parse(String((last ? hits.at(-1) : hits[0]).params.text));
};

describe("portal_app: ArcGIS Hub sites", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("asks first, showing the address it found free; nothing is created until confirm", async () => {
		const { ctx, calls } = setup({ [`GET /domains/${HOST}`]: () => ({ status: 200, body: { hostname: HOST } }) });
		const e: any = await app(ctx, { kind: "hub", title: "Parks" } as any).catch((x) => x);
		expect(e).toMatchObject({ code: "confirm_required", preview: { title: "Parks", address: "https://parks-1-acme.hub.arcgis.com", sections: 2, pages: [] } });
		expect(e.hint).toMatch(/registers the address with ArcGIS Hub/);
		// the taken name was tried, then the next one, both by asking the Hub domain service
		expect(calls.filter((c) => c.via === "hub").map((c) => c.url)).toEqual([`GET /domains/${HOST}`, "GET /domains/parks-1-acme.hub.arcgis.com"]);
		expect(calls.some((c) => c.url.endsWith("/addItem"))).toBe(false);
	});

	it("follows hub-common: add the item, register the address, save the client key it answers with", async () => {
		const { ctx, calls } = setup();
		const out: any = await app(ctx, { kind: "hub", title: "Parks", summary: "Our parks", confirm: true,
			colors: { header: "#1D4644", header_text: "#fff", button: "#9d2236" } } as any);
		const order = calls.filter((c) => c.via === "hub" || /addItem$|update$/.test(c.url)).map((c) => c.url.replace(/^.*sharing\/rest\//, ""));
		expect(order).toEqual([`GET /domains/${HOST}`, "content/users/jdoe_gis/addItem", "POST /domains", `content/users/jdoe_gis/items/${NEW}/update`]);

		const add = calls.find((c) => c.url.endsWith("/addItem"))!.params as any;
		expect(add).toMatchObject({ type: "Hub Site Application", title: "Parks", snippet: "Our parks", url: `https://${HOST}`, typeKeywords: "Hub Site,hubSite",
			properties: { orgUrlKey: "acme", defaultHostname: "", customHostname: "", clientId: "", subdomain: "", schemaVersion: 1.9 } });
		expect(calls.find((c) => c.url === "POST /domains")!.params).toEqual({ hostname: HOST, clientKey: "", orgId: "ORG123", orgTitle: "Acme City", orgKey: "Acme",
			siteId: NEW, siteTitle: "Parks", sslOnly: true });

		const data = dataOf(calls, `/items/${NEW}/update`);
		expect(Object.keys(data).sort()).toEqual(["catalogV2", "feeds", "settings", "telemetry", "useCatalogV2", "values"]);
		expect(data).toMatchObject({ feeds: {}, useCatalogV2: true,
			settings: { features: { "hub:site:events": false, "hub:site:content": true, "hub:site:discussions": false, "hub:site:feature:follow": true,
				"hub:site:feature:discussions": true, "hub:feature:ai-assistant": false } },
			telemetry: { consentNotice: { allowPrivacyConfig: false, disclaimer: [{ text: "", default: true }], policyURL: "" } },
			catalogV2: { schemaVersion: 1, title: "Default Catalog", scopes: { item: { targetEntity: "item", filters: [] }, event: { targetEntity: "event", filters: [] } },
				collections: [] } });
		const v = data.values;
		expect(Object.keys(v).sort()).toEqual(["capabilities", "clientId", "contentViews", "customHostname", "defaultExtent", "defaultHostname", "faviconUrl", "layout",
			"map", "pages", "subdomain", "theme", "title", "uiVersion", "updatedAt", "updatedBy"]);
		expect(v).toMatchObject({ title: "Parks", subdomain: "parks", defaultHostname: HOST, clientId: "CLIENT-KEY-1", uiVersion: "2.4", pages: [], updatedBy: "jdoe_gis",
			map: { basemaps: { primary: SELF.defaultBasemap } }, defaultExtent: SELF.defaultExtent,
			capabilities: ["api_explorer", "pages", "my_data", "social_logins", "json_chart_card", "document_iframes", "items_view", "app_page", "globalNav", "socialSharing"] });
		expect(v.theme).toEqual({ header: { background: "#1d4644", text: "#ffffff" }, body: { background: "#fff", text: "#4c4c4c", link: "#0079c1" },
			button: { background: "#9d2236", text: "#fff" }, logo: { small: "" }, fonts: { base: { url: "", family: "Avenir Next" }, heading: { url: "", family: "Avenir Next" } },
			globalNav: { background: "#1d4644", text: "#ffffff" } });
		expect(v.layout.header).toMatchObject({ component: { name: "site-header", settings: { title: "Parks", headerType: "default", schemaVersion: 3, menuLinks: [] } } });
		expect(v.layout.footer).toEqual({ component: { name: "site-footer", settings: { footerType: "none", markdown: "", schemaVersion: 2.1 } }, showEditor: false });
		// without sections: the site's name over its summary, and a block to edit
		expect(v.layout.sections).toHaveLength(2);
		expect(v.layout.sections[0].rows.map((r: any) => r.cards[0].component.name)).toEqual(["spacer-card", "markdown-card", "markdown-card", "spacer-card"]);
		expect(v.layout.sections[0].rows[1].cards[0].component.settings.markdown).toBe("<h1>Parks</h1>");
		expect(out).toMatchObject({ kind: "hub", app: { id: NEW }, open: `https://${HOST}`, address: HOST, sections: 2, pages: [] });
	});

	it("sections and cards are the ones real sites carry", async () => {
		const known = new Map<string, any>([[MAP, { item: { id: MAP, title: "Parks map", type: "Web Map" } }], [ID2, { item: { id: ID2 } }],
			[`${ID}|0`, { item: { id: ID, title: "City parks" }, layers: [{ id: 0, url: `${SVC}/0`, info: { name: "Parks", objectIdField: "OBJECTID",
				fields: [{ name: "OBJECTID", type: "esriFieldTypeOID" }, { name: "AREA_HA", type: "esriFieldTypeDouble" }] } }] }]]);
		const plain: any = section({ cards: [{ type: "text", text: "## Hello" }] }, "s", known);
		expect(plain).toMatchObject({ containment: "fixed", isFooter: false, visibility: { access: "default", groups: [] },
			style: { background: { isFile: false, isUrl: true, state: "", display: {}, transparency: 0, position: { x: "center", y: "center" }, color: "transparent" }, rowLayout: "box" } });
		expect(plain.style.color).toBeUndefined();
		expect(plain.rows[0].cards[0]).toEqual({ component: { name: "markdown-card", settings: { schemaVersion: 2.1, markdown: "## Hello", cardId: expect.stringMatching(/^c[a-z0-9]{8}$/) } }, width: 12 });

		const hero: any = section({ image: "https://x.example/hero.jpg", rows: [[{ type: "image", url: "https://x.example/a.png", alt: "A", width: 4 },
			{ type: "map", webmap_id: MAP, height: 500, legend: true }], [{ type: "stat", target: ID, title: "Parks" },
			{ type: "stat", target: ID, statistic: "sum", field: "area_ha", color: "#0A0" }, { type: "app", item_id: ID2 }],
		[{ type: "embed", url: "https://x.example/page" }], [{ type: "search" }], [{ type: "spacer", height: 50 }]] }, "s", known);
		expect(hero.style).toMatchObject({ color: "#ffffff", background: { state: "valid", transparency: 50, color: "#000000", image: "https://x.example/hero.jpg" } });
		expect(hero.rows[0].cards.map((c: any) => c.width)).toEqual([4, 8]);
		expect(hero.rows[1].cards.map((c: any) => c.width)).toEqual([4, 4, 4]);
		const [image, map] = hero.rows[0].cards.map((c: any) => c.component);
		expect(image).toMatchObject({ name: "image-card", settings: { src: "https://x.example/a.png", fileSrc: "", cropSrc: "", alt: "A", caption: "", captionAlign: "center",
			hyperlink: "", hyperlinkTabOption: "new", isUrl: true, isFile: false, state: "valid", display: { position: { x: "center", y: "center" }, reflow: false } } });
		expect(map).toMatchObject({ name: "webmap-card", settings: { webmap: MAP, webscene: null, title: "Parks map", titleAlign: "left", height: "500", showTitle: false,
			enableMapLegend: true, mobileItem: null, mobileWebmap: null, mobileWebscene: null, mobileTitle: "New Map", mobileTitleAlign: "left", mobileHeight: 500,
			mobileShowTitle: true, mobileEnableMapLegend: false } });
		const [count, sum, dash] = hero.rows[1].cards.map((c: any) => c.component);
		expect(count.settings).toMatchObject({ url: `${SVC}/0`, statFieldName: "OBJECTID", statFieldType: "esriFieldTypeOID", statType: "count", statValueAlign: "center",
			statValueColor: "#1F3A4D", decimalPlaces: 0, title: "Parks", titleAlign: "center", leadingText: "", trailingText: "", trailingTextAlign: "center",
			formatNumberGroupings: true, showAsCurrency: false, timeout: 30, itemId: ID, itemTitle: "City parks", layerId: 0, layerName: "Parks", where: "", hideSource: true });
		expect(sum.settings).toMatchObject({ statFieldName: "AREA_HA", statFieldType: "esriFieldTypeDouble", statType: "sum", statValueColor: "#00aa00" });
		expect(dash).toMatchObject({ name: "app-card", settings: { itemId: ID2, itemUrl: "", itemTitle: "", title: "", page: "", height: "700", scrollable: false,
			mobileItem: "", mobileItemId: "", mobileItemTitle: "", mobileTitle: "", mobileHeight: 500, mobileScrollable: true, shareable: false, mobileShareable: true,
			shareableOnHover: true, mobileShareableOnHover: true } });
		expect(hero.rows[2].cards[0].component).toMatchObject({ name: "iframe-card", settings: { src: "https://x.example/page", height: "700", scrollable: true,
			shareable: false, mobileShareable: true, shareableOnHover: true, mobileShareableOnHover: true } });
		expect(hero.rows[3].cards[0].component.settings).toMatchObject({ browseButtonText: "Browse", browseButtonStyle: "solid", showBrowseButton: false,
			showLocation: false, size: "medium", searchPlaceholder: "Search..." });
		expect(hero.rows[4].cards[0]).toMatchObject({ component: { name: "spacer-card", settings: { height: 50 } }, settings: { height: 100 }, width: 12 });

		expect(() => section({ rows: [[{ type: "text", text: "a", width: 8 }, { type: "text", text: "b", width: 6 }]] }, "s", known)).toThrow(/add up to more than 12/);
		expect(() => section({ cards: [{ type: "image", url: "http://x.example/a.png" }] }, "s", known)).toThrow(/s\.rows\[0\]\[0\]\.url must be an https link/);
		expect(() => section({ cards: [{ type: "video" as any }] }, "s", known)).toThrow(/type must be text \| image \| map/);
		expect(() => section({ cards: [{ type: "stat", target: ID, statistic: "sum" }] }, "s", known)).toThrow(/field is required for sum/);
		expect(() => section({} as any, "s", known)).toThrow(/give rows .* or cards/);
		expect(slugify("  City Parks & Trails! ")).toBe("city-parks-trails");
		expect(slugify("حدائق")).toBe("site"); // a name with no Latin letters or digits
	});

	it("pages are their own items, tied to the site by an entry on each side and a menu link", async () => {
		const { ctx, calls } = setup();
		const out: any = await app(ctx, { kind: "hub", title: "Parks", confirm: true, options: { subdomain: "Parks",
			sections: [{ cards: [{ type: "map", webmap_id: MAP }] }], pages: [{ title: "About us", sections: [{ cards: [{ type: "stat", target: ID }] }] }] } } as any);
		const page = calls.filter((c) => c.url.endsWith("/addItem"))[1].params as any;
		expect(page).toMatchObject({ type: "Hub Page", title: "About us", typeKeywords: "hubPage,slug|acme|about-us", properties: { slug: "about-us", schemaVersion: 1.1, orgUrlKey: "acme" } });
		const pageData = JSON.parse(page.text);
		expect(pageData).toMatchObject({ values: { sites: [{ id: NEW, title: "Parks" }], updatedBy: "jdoe_gis" }, view: { contacts: [], featuredContentIds: [], showMap: true } });
		expect(pageData.values.layout.sections[0].rows[0].cards[0].component.name).toBe("summary-statistic-card");
		const v = dataOf(calls, `/items/${NEW}/update`).values;
		expect(v.pages).toEqual([{ id: PAGE, title: "About us", slug: "about-us" }]);
		expect(v.layout.header.component.settings.menuLinks).toEqual([{ id: PAGE, type: "Hub Page", name: "About us", external: false, title: "About us" }]);
		expect(out.pages).toEqual([{ id: PAGE, title: "About us", slug: "about-us" }]);
		// the items the cards show were read before the address was even looked up
		const firstHub = calls.findIndex((c) => c.via === "hub");
		expect(calls.findIndex((c) => c.url.endsWith(`/content/items/${MAP}`))).toBeLessThan(firstHub);
	});

	it("a failure after the item exists releases the address and removes what was made", async () => {
		const refused = setup({ "POST /domains": () => ({ status: 400, body: { error: { title: "Bad Request", detail: "hostname already exists" } } }) });
		await expect(app(refused.ctx, { kind: "hub", title: "Parks", confirm: true } as any)).rejects.toMatchObject({ code: "hub_error",
			message: expect.stringContaining("hostname already exists") });
		expect(refused.urls().at(-1)).toMatch(new RegExp(`/items/${NEW}/delete$`));
		expect(refused.calls.some((c) => c.url.startsWith("DELETE /domains"))).toBe(false); // nothing was registered

		const late = setup({ [`${USER}/items/${NEW}/update`]: () => { throw new Error("update failed"); } });
		await expect(app(late.ctx, { kind: "hub", title: "Parks", confirm: true, options: { pages: [{ title: "About" }] } } as any)).rejects.toThrow(/update failed/);
		const after = late.urls().slice(late.urls().findIndex((u) => u.endsWith("/update")) + 1);
		expect(after).toEqual([`DELETE /domains/?siteId=${NEW}`, expect.stringMatching(new RegExp(`/items/${PAGE}/delete$`)), expect.stringMatching(new RegExp(`/items/${NEW}/delete$`))]);
	});

	it("bad content is refused before any address is looked up; too many pages; a missing title", async () => {
		const { ctx, calls } = setup();
		await expect(app(ctx, { kind: "hub", title: "Parks", confirm: true, options: { sections: [{ cards: [{ type: "map", webmap_id: "Parks map" }] }] } } as any))
			.rejects.toThrow(/a map card needs webmap_id \(an item id\)/);
		await expect(app(ctx, { kind: "hub", title: "Parks", confirm: true, options: { sections: [{ cards: [{ type: "map", webmap_id: ID2 }] }] } } as any))
			.rejects.toThrow(/shows a Web Map or Web Scene; .* is a Dashboard/);
		await expect(app(ctx, { kind: "hub", title: "Parks", options: { pages: Array.from({ length: 6 }, (_, i) => ({ title: `P${i}` })) } } as any))
			.rejects.toMatchObject({ code: "too_many" });
		await expect(app(ctx, { kind: "hub" } as any)).rejects.toThrow(/title is required/);
		await expect(app(ctx, { kind: "hub", title: "Parks", options: { subdomain: "x".repeat(70) } } as any)).rejects.toThrow(/too long/);
		expect(calls.some((c) => c.via === "hub" || c.url.endsWith("/addItem"))).toBe(false);
		const guide: any = await app(ctx, { kind: "hub", action: "templates" } as any);
		expect(guide.content.cards).toContain("stat {target");
	});

	it("an Enterprise portal has no domain service: the subdomain is a keyword and the address is under the portal", async () => {
		const portal = { ...props, isPortal: true, portal: "https://gis.example.com/portal" };
		const { ctx, calls } = setup({ "/search": (p) => ({ results: /hubsubdomain\|parks"$/.test(String(p.q)) ? [{ typeKeywords: ["hubSite", "hubsubdomain|parks"] }] : [] }),
			"/portals/self": () => ({ ...SELF, urlKey: undefined }) }, portal);
		const out: any = await app(ctx, { kind: "hub", title: "Parks", confirm: true, options: { pages: [{ title: "About" }] } } as any);
		expect(calls.some((c) => c.via === "hub")).toBe(false);
		const add = calls.find((c) => c.url.endsWith("/addItem"))!.params as any;
		expect(add).toMatchObject({ type: "Site Application", typeKeywords: "Hub Site,hubSite,hubsubdomain|parks-1", url: "https://gis.example.com/portal/apps/sites/#/parks-1" });
		expect(calls.filter((c) => c.url.endsWith("/addItem"))[1].params.type).toBe("Site Page");
		const v = dataOf(calls, `/items/${NEW}/update`).values;
		expect(v).toMatchObject({ clientId: "arcgisonline", subdomain: "parks-1", defaultHostname: "" });
		expect(v.capabilities).not.toContain("socialSharing");
		expect(out.open).toBe("https://gis.example.com/portal/apps/sites/#/parks-1");
	});
});

describe("the Hub API call", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("sends JSON with the bare token in the Authorization header, and returns the status as part of the answer", async () => {
		const seen: any[] = [];
		const fetchImpl = (async (url: string, init: RequestInit) => {
			seen.push({ url, init });
			return new Response(init.method === "GET" ? "" : JSON.stringify({ id: "1", clientKey: "K" }), { status: init.method === "GET" ? 404 : 200 });
		}) as unknown as typeof fetch;
		expect(await hubApi(`${HUB_API}/domains/x-acme.hub.arcgis.com`, "GET", undefined, "TOKEN-123", fetchImpl)).toEqual({ status: 404, body: null });
		expect(seen[0].init.headers).toEqual({ Authorization: "TOKEN-123" });
		expect(seen[0].url).not.toContain("TOKEN");
		expect(await hubApi(`${HUB_API}/domains`, "POST", { hostname: "x" }, "TOKEN-123", fetchImpl)).toEqual({ status: 200, body: { id: "1", clientKey: "K" } });
		expect(seen[1].init).toMatchObject({ method: "POST", body: '{"hostname":"x"}', headers: { Authorization: "TOKEN-123", "Content-Type": "application/json" } });
	});

	it("exists only for an ArcGIS Online account, goes only to hub.arcgis.com, and counts against the request budget", async () => {
		const fetchMock = vi.fn(async () => new Response("", { status: 404 }));
		vi.stubGlobal("fetch", fetchMock);
		const ctx = makeCtx(props, [], 10);
		await ctx.hub!("GET", "/domains/x-acme.hub.arcgis.com");
		expect(String((fetchMock.mock.calls[0] as any[])[0])).toBe("https://hub.arcgis.com/api/v3/domains/x-acme.hub.arcgis.com");
		expect(ctx.budget!.used).toBe(1);
		expect(makeCtx({ ...props, isPortal: true, portal: "https://gis.example.com/portal" }, [], 10).hub).toBeUndefined();
	});
});
