import { describe, expect, it } from "vitest";
import { exportItem, item, itemWrite, jobStatus, suggestMetadata } from "../../src/tools/portal_item/handler";
import { fakeCtx, ID, ID2, props, silence, SVC, USER } from "../helpers";

describe("portal_item: read", () => {
	it("get lists a feature service's layers and tables with their index", async () => {
		const { ctx } = fakeCtx({
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Pts", type: "Feature Service", url: SVC,
				typeKeywords: ["Hosted Service"], tags: [] }),
			"/FeatureServer": () => ({ layers: [{ id: 0, name: "pts", geometryType: "esriGeometryPoint" }],
				tables: [{ id: 3, name: "visits" }] }),
		});
		const out: any = await item(ctx, { item_id: ID });
		expect(out.is_hosted).toBe(true);
		expect(out.layers).toEqual([
			{ index: 0, kind: "layer", id: 0, name: "pts", geometryType: "esriGeometryPoint", url: `${SVC}/0` },
			{ index: 1, kind: "table", id: 3, name: "visits", geometryType: null, url: `${SVC}/3` },
		]);
	});

	it("data is truncated to max_chars", async () => {
		const { ctx } = fakeCtx({ [`/content/items/${ID}/data`]: () => ({ big: "x".repeat(5000) }) });
		const out: any = await item(ctx, { item_id: ID, action: "data", max_chars: 1000 });
		expect(out.chars).toBeGreaterThan(5000);
		expect(typeof out.data).toBe("string");
		expect(out.data).toContain("more chars");
	});
});

describe("portal_item: write", () => {
	it("update sends only updatable keys, joins tags, and reports before/after", async () => {
		silence();
		let state: Record<string, unknown> = { id: ID, owner: "jdoe_gis", title: "Old", tags: ["a"], type: "CSV" };
		const { ctx, calls } = fakeCtx({
			[`/content/items/${ID}`]: () => state,
			[`${USER}/items/${ID}/update`]: (p) => {
				state = { ...state, title: p.title, tags: String(p.tags).split(",") };
				return { success: true };
			},
		});
		const out: any = await itemWrite(ctx, { action: "update", item_id: ID,
			properties: { title: "New", tags: ["x", "y"], owner: "someone_else" } });
		expect(calls.find((c) => c.url.endsWith("/update"))!.params).toEqual({ title: "New", tags: "x,y" });
		expect(out).toMatchObject({ updated: true, before: { title: "Old" }, after: { title: "New", tags: ["x", "y"] },
			rejected_keys: ["owner"] });
		await expect(itemWrite(ctx, { action: "update", item_id: ID, properties: { owner: "x" } }))
			.rejects.toMatchObject({ code: "nothing_to_do" });
	});

	it("delete refuses protected items and otherwise needs confirm", async () => {
		silence();
		let isProtected = true;
		const { ctx, urls } = fakeCtx({
			[`/content/items/${ID}`]: () => ({ id: ID, owner: "jdoe_gis", title: "Pts", type: "Feature Service", protected: isProtected }),
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [{ id: ID2 }] }),
			[`${USER}/items/${ID}/delete`]: () => ({ success: true }),
		});
		await expect(itemWrite(ctx, { action: "delete", item_id: ID, confirm: true })).rejects.toMatchObject({ code: "protected" });
		isProtected = false;
		await expect(itemWrite(ctx, { action: "delete", item_id: ID })).rejects.toMatchObject({
			code: "confirm_required", preview: { items_that_use_it: 1 }, hint: "Items that use it will break." });
		expect(urls().some((u) => u.endsWith("/delete"))).toBe(false);
		expect(await itemWrite(ctx, { action: "delete", item_id: ID, confirm: true })).toMatchObject({ item_id: ID, deleted: true, permanent: false });
	});

	it("move with no folder goes to the root", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			[`/content/items/${ID}`]: () => ({ id: ID, owner: "jdoe_gis" }),
			[`${USER}/items/${ID}/move`]: () => ({ success: true }),
		});
		await itemWrite(ctx, { action: "move", item_id: ID });
		expect(calls.at(-1)!.params).toEqual({ folder: "/" });
	});
});

// A site's addresses are read and released the way @esri/hub-common's deleteSite does it; the two endpoints were checked
// against hub.arcgis.com in 2026-12 (GET /domains?siteId= answers a list, empty when the site has none).
describe("portal_item: deleting a Hub site", () => {
	const HOST = "parks-acme.hub.arcgis.com";
	const PAGE = "e".repeat(32);
	const site = (extra: Record<string, (p: Record<string, unknown>) => unknown> = {}) => fakeCtx({
		[`/content/items/${ID}`]: () => ({ id: ID, title: "Parks", type: "Hub Site Application", owner: "jdoe_gis", url: `https://${HOST}` }),
		[`/content/items/${ID}/data`]: () => ({ values: { pages: [{ id: PAGE, title: "About", slug: "about" }] } }),
		[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [] }),
		[`${USER}/items/${ID}/delete`]: () => ({ success: true }),
		[`GET /domains?siteId=${ID}`]: () => ({ status: 200, body: [{ id: "9001", hostname: HOST, siteId: ID, clientKey: "K" }] }),
		"DELETE /domains": () => ({ status: 200, body: null }),
		...extra,
	});

	it("shows the address and the pages before asking; nothing is released or deleted without confirm", async () => {
		const { ctx, calls } = site();
		const e: any = await itemWrite(ctx, { action: "delete", item_id: ID }).catch((x) => x);
		expect(e).toMatchObject({ code: "confirm_required", preview: { site: { addresses: [HOST], pages: [{ id: PAGE, title: "About" }] } } });
		expect(e.hint).toBe(`Its address (${HOST}) is released: anyone can take it afterwards. Its pages are items of their own and stay: delete them too if they are no longer needed.`);
		expect(calls.filter((c) => c.via === "hub").map((c) => c.url)).toEqual([`GET /domains?siteId=${ID}`]);
		expect(calls.some((c) => c.url.endsWith("/delete"))).toBe(false);
	});

	it("releases the address first, then deletes the item", async () => {
		silence();
		const { ctx, calls } = site();
		const out = await itemWrite(ctx, { action: "delete", item_id: ID, confirm: true, permanent: true });
		const tail = calls.slice(-2).map((c) => c.url.replace(/^.*sharing\/rest\//, ""));
		expect(tail).toEqual([`DELETE /domains/?siteId=${ID}`, `content/users/jdoe_gis/items/${ID}/delete`]);
		expect(calls.at(-1)!.params).toEqual({ permanentDelete: true });
		expect(out).toMatchObject({ item_id: ID, deleted: true, released_addresses: [HOST], pages_left: [{ id: PAGE, title: "About" }] });
	});

	it("if Hub refuses, or cannot be asked, the site is left whole", async () => {
		const refused = site({ "DELETE /domains": () => ({ status: 403, body: { status: 403, error: { title: "Forbidden", detail: "not a member of the org" } } }) });
		await expect(itemWrite(refused.ctx, { action: "delete", item_id: ID, confirm: true })).rejects.toMatchObject({ code: "hub_error",
			message: "ArcGIS Hub did not release the site's address (HTTP 403: not a member of the org). Nothing was deleted." });
		expect(refused.calls.some((c) => c.url.endsWith(`/items/${ID}/delete`))).toBe(false);
		const down = site({ [`GET /domains?siteId=${ID}`]: () => ({ status: 503, body: null }) });
		await expect(itemWrite(down.ctx, { action: "delete", item_id: ID, confirm: true })).rejects.toMatchObject({ code: "hub_error" });
		expect(down.calls.some((c) => c.url.endsWith("/delete"))).toBe(false);
	});

	it("a site with no address, an Enterprise site, and any other item make no call to release one", async () => {
		silence();
		const none = site({ [`GET /domains?siteId=${ID}`]: () => ({ status: 200, body: [] }) });
		expect(await itemWrite(none.ctx, { action: "delete", item_id: ID, confirm: true })).toMatchObject({ deleted: true, released_addresses: [] });
		expect(none.calls.some((c) => c.url.startsWith("DELETE /domains"))).toBe(false);

		const portal = fakeCtx({ [`/content/items/${ID}`]: () => ({ id: ID, title: "Parks", type: "Site Application", owner: "jdoe_gis" }),
			[`/content/items/${ID}/data`]: () => ({ values: { pages: [] } }), [`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [] }),
			[`${USER}/items/${ID}/delete`]: () => ({ success: true }) }, { ...props, isPortal: true });
		expect(await itemWrite(portal.ctx, { action: "delete", item_id: ID, confirm: true })).toMatchObject({ item_id: ID, deleted: true, released_addresses: [], pages_left: [] });
		expect(portal.calls.some((c) => c.via === "hub")).toBe(false);

		const map = fakeCtx({ [`/content/items/${ID}`]: () => ({ id: ID, title: "M", type: "Web Map", owner: "jdoe_gis" }),
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [] }), [`${USER}/items/${ID}/delete`]: () => ({ success: true }) });
		expect(await itemWrite(map.ctx, { action: "delete", item_id: ID, confirm: true })).toMatchObject({ item_id: ID, deleted: true, permanent: false });
		expect(map.calls.some((c) => c.via === "hub")).toBe(false);
	});
});

describe("portal_item: export and metadata", () => {
	it("export starts the job in the user's content, waits for it, and returns a download link", async () => {
		silence();
		const statuses = ["processing", "completed"];
		const { ctx, calls } = fakeCtx({
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Pts", type: "Feature Service", tags: ["a"] }),
			[`${USER}/export`]: () => ({ exportItemId: ID2, jobId: "j1", type: "CSV" }),
			[`${USER}/items/${ID2}/status`]: () => ({ status: statuses.shift() ?? "completed" }),
			[`/content/items/${ID2}`]: () => ({ id: ID2, title: "Pts_csv", type: "CSV", owner: "jdoe_gis" }),
		});
		const out: any = await exportItem(ctx, { item_id: ID, format: "csv" });
		expect(calls.find((c) => c.url.endsWith("/export"))!.params).toMatchObject({ itemId: ID, exportFormat: "CSV", title: "Pts_csv" });
		expect(out).toMatchObject({ status: "completed", format: "CSV", export_item: { id: ID2 },
			download_url: `https://www.arcgis.com/sharing/rest/content/items/${ID2}/data` });
		await expect(exportItem(ctx, { item_id: ID, format: "pdf" })).rejects.toMatchObject({ code: "bad_argument" });
	});

	it("export with wait=false returns its job, and job_status follows it up", async () => {
		silence();
		const statuses = ["processing", "completed"];
		const { ctx, calls } = fakeCtx({
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Pts", type: "Feature Service", tags: [] }),
			[`${USER}/export`]: () => ({ exportItemId: ID2, jobId: "j1", type: "CSV" }),
			[`${USER}/items/${ID2}/status`]: () => ({ status: statuses.shift(), statusMessage: "" }),
			[`/content/items/${ID2}`]: () => ({ id: ID2, title: "Pts_csv", type: "CSV", owner: "jdoe_gis" }),
		});
		const started: any = await exportItem(ctx, { item_id: ID, format: "csv", wait: false });
		expect(started.job).toEqual({ item_id: ID2, job_id: "j1", job_type: "export" });
		expect(started.status).toMatch(/^still processing/);
		expect(calls.some((c) => c.url.endsWith("/status"))).toBe(false);

		const running: any = await jobStatus(ctx, started.job);
		expect(calls.at(-1)!.params).toEqual({ jobId: "j1", jobType: "export" });
		expect(running).toMatchObject({ status: "processing", done: false, next: expect.stringMatching(/ask again/) });
		expect(running.item).toBeUndefined();
		const done: any = await jobStatus(ctx, started.job);
		expect(done).toMatchObject({ status: "completed", done: true, item: { id: ID2 },
			next: `download: https://www.arcgis.com/sharing/rest/content/items/${ID2}/data` });
		await expect(jobStatus(ctx, { item_id: ID2 })).rejects.toThrow(/job_id is required/);
		await expect(jobStatus(ctx, { item_id: ID2, job_id: "j1", job_type: "delete" })).rejects.toThrow(/publish \| export/);
	});

	it("export refuses items that are not feature layers", async () => {
		const { ctx } = fakeCtx({ [`/content/items/${ID}`]: () => ({ id: ID, title: "M", type: "Web Map" }) });
		await expect(exportItem(ctx, { item_id: ID, format: "csv" })).rejects.toMatchObject({ code: "unsupported" });
	});

	it("suggest_metadata reads the layers, and apply merges the tags into the item", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Roads", type: "Feature Service", url: SVC, owner: "jdoe_gis", tags: ["mine"] }),
			"/FeatureServer": () => ({ layers: [{ id: 0, name: "roads" }] }),
			[`${SVC}/0`]: () => ({ name: "roads", geometryType: "esriGeometryPolyline", fields: [{ name: "OBJECTID" }, { name: "SPEED" }, { name: "LANES" }] }),
			[`${SVC}/0/query`]: () => ({ count: 42 }),
			[`${USER}/items/${ID}/update`]: () => ({ success: true }),
		});
		const draft: any = await suggestMetadata(ctx, { item_id: ID });
		expect(draft).toMatchObject({ applied: false, suggestion: { theme: "transportation" } });
		expect(draft.suggestion.summary).toContain("(42 features)");
		await expect(suggestMetadata(ctx, { item_id: ID, apply: true })).rejects.toMatchObject({ code: "confirm_required" });
		const applied: any = await suggestMetadata(ctx, { item_id: ID, apply: true, confirm: true });
		const sent = calls.find((c) => c.url.endsWith("/update"))!.params;
		expect(String(sent.tags).split(",")[0]).toBe("mine");
		expect(applied.applied).toBe(true);
	});
});
