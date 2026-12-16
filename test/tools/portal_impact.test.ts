/**
 * portal_impact: the evidence behind "what breaks if I change this". Every reference must name the JSON path or the
 * dependency record it came from, and the severity must follow from where the reference sits - not from the item type.
 */
import { describe, expect, it } from "vitest";
import { findReferences, impact, parseLayerUrl } from "../../src/tools/portal_impact/handler";
import { fakeCtx, ID, silence, SVC } from "../helpers";

const MAP = "1".repeat(32);
const APP = "2".repeat(32);
const SURVEY = "3".repeat(32);
const LAYER = `${SVC}/0`;

/** A portal with one service item, a web map that draws it, an app built on the item and a survey that only relates. */
function portal(overrides: Record<string, (params: Record<string, unknown>) => unknown> = {}) {
	return fakeCtx({
		[`/content/items/${ID}`]: () => ({ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }),
		[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [
			{ id: MAP, title: "Parcels map", type: "Web Map", owner: "jdoe_gis" },
			{ id: APP, title: "Parcels dashboard", type: "Dashboard", owner: "sara" },
			{ id: SURVEY, title: "Field survey", type: "Form", owner: "sara" },
		] }),
		[`/content/items/${ID}/data`]: () => ({ layers: [] }),
		[`/content/items/${MAP}/data`]: () => ({
			operationalLayers: [{ id: "parcels", url: SVC, title: "Parcels" }],
			popupInfo: { fieldInfos: [{ fieldName: "PARCEL_ID" }, { fieldName: "AREA" }] },
			applicationProperties: { search: { fields: [{ name: "PARCEL_ID" }] } },
		}),
		[`/content/items/${APP}/data`]: () => ({ itemId: ID, widgets: [{ config: { definitionExpression: "AREA > 0" } }] }),
		[`/content/items/${SURVEY}/data`]: () => ({ questions: [{ type: "text", label: "Notes" }] }),
		"/search": () => ({ results: [{ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }] }),
		...overrides,
	});
}

describe("portal_impact", () => {
	it("finds what draws the item, what is built on it, and what only relates to it - each with its path and severity", async () => {
		silence();
		const { ctx } = portal();
		const report = await impact(ctx, { item_id: ID });
		const byItem = (id: string) => report.references.filter((r) => r.item_id === id);
		// the web map draws the service: changing or removing it breaks the map
		expect(byItem(MAP)).toEqual([expect.objectContaining({ path: "operationalLayers[0].url", severity: "will_break" })]);
		// the dashboard is built on the item id
		expect(byItem(APP)).toEqual([expect.objectContaining({ path: "itemId", severity: "will_break" })]);
		// the survey depends on it according to the portal, but its document does not name it: the record is kept, and said
		expect(byItem(SURVEY)).toEqual([expect.objectContaining({ path: null, severity: "informational" })]);
		expect(byItem(SURVEY)[0].why).toContain("does not name it");
		expect(report.counts).toEqual({ will_break: 2, will_degrade: 0, informational: 1 });
		expect(report.summary).toContain("3 item(s) reference this item");
		expect(report.summary).toContain("2 will break");
		expect(report.target).toMatchObject({ kind: "item", item_id: ID, service_url: SVC, title: "Parcels" });
	});

	it("a field is judged by what reads it: a definition expression breaks, a popup or a search field only dents", async () => {
		silence();
		const { ctx } = portal();
		const report = await impact(ctx, { item_id: ID, field: "PARCEL_ID" });
		const paths = report.references.map((r) => `${r.path}:${r.severity}`).sort();
		// the map's popup and its search field read the field; the dashboard filters on AREA, which is not this field
		expect(paths).toEqual([
			"applicationProperties.search.fields[0].name:will_degrade",
			"popupInfo.fieldInfos[0].fieldName:will_degrade",
		].sort());
		expect(report.target.kind).toBe("field");
		// the same field in a filter is a break, because the query itself stops working
		const filtered = await impact(ctx, { item_id: ID, field: "AREA" });
		expect(filtered.references).toContainEqual(expect.objectContaining({
			item_id: APP, path: "widgets[0].config.definitionExpression", severity: "will_break" }));
	});

	it("scopes the content scan to the organization, and keeps group-shared content in it", async () => {
		silence();
		const { ctx, calls } = portal();
		await impact(ctx, { item_id: ID });
		const scan = calls.filter((c) => c.url.endsWith("/search"));
		expect(scan.length).toBeGreaterThan(0);
		expect(String(scan[0].params.q)).toContain("orgid:ORG");
		expect(String(scan[0].params.q)).toContain("access:shared");
	});

	it("does not count a service's missing data document as a failed read", async () => {
		silence();
		// a hosted feature service has no data document at all: the portal answers "Item does not have data"
		const { ctx, calls } = portal({
			[`/content/items/${ID}/data`]: () => { throw new Error("Item does not have data. (https://www.arcgis.com)"); },
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [] }),
			"/search": () => ({ results: [], total: 0 }),
		});
		const report = await impact(ctx, { item_id: ID, field: "PARCEL_ID" });
		expect(report.checked.failed).toBe(0);
		// the service's own document is not even asked for: it cannot have one
		expect(calls.some((c) => c.url.endsWith(`/content/items/${ID}/data`))).toBe(false);
		// and a complete scan that found nothing reads as an answer, not as a warning
		expect(report.summary).not.toContain("could not be read");
		expect(report.summary).toContain("Nothing references this field");
		// the two facts are said once each: a real failure is not also called "nothing was read"
		const failing = portal({
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [{ id: MAP, title: "Parcels map", type: "Web Map" }] }),
			[`/content/items/${MAP}/data`]: () => { throw new Error("read failed"); },
			"/search": () => ({ results: [], total: 0 }),
		});
		const broken = await impact(failing.ctx, { item_id: ID });
		expect(broken.summary).toContain("1 item document(s) could not be read");
		expect(broken.summary).not.toContain("no item document was read");
	});

	it("counts a failed dependency read instead of reading it as no dependents", async () => {
		silence();
		// the portal's own record is half the answer: a 500 on it is not "nothing depends on this"
		const { ctx } = portal({
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => { throw new Error("HTTP 500 (dependency index)"); },
			"/search": () => ({ results: [], total: 0 }),
		});
		const report = await impact(ctx, { item_id: ID });
		expect(report.checked.failed).toBe(1);
		expect(report.summary).not.toContain("Changing it is safe");
		expect(report.summary).toContain("1 item document(s) could not be read");
	});

	it("never calls a change safe when the scan could not read everything", async () => {
		silence();
		// a dependent whose document cannot be read: an empty reference list is not evidence of anything
		const { ctx } = portal({
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [{ id: MAP, title: "Parcels map", type: "Web Map" }] }),
			[`/content/items/${MAP}/data`]: () => { throw new Error("read failed"); },
			"/search": () => ({ results: [], total: 0 }),
		});
		const report = await impact(ctx, { item_id: ID });
		expect(report.checked.failed).toBe(1);
		expect(report.summary).toContain("Not fully checked");
		expect(report.summary).toContain("could not be read");
		expect(report.summary).not.toContain("safe");
		// and the record it kept says why it has no path, instead of claiming the document does not name the target
		expect(report.references[0].why).toContain("could not be read");
	});

	it("a field is only reported where the document points at the target layer, not on another layer that shares the name", async () => {
		silence();
		const OTHER = "4".repeat(32);
		// one map, two layers of the same service: the target's popup reads STATUS, the other layer filters on STATUS
		const { ctx } = portal({
			[`/content/items/${MAP}/data`]: () => ({
				operationalLayers: [
					{ id: "parcels", url: LAYER, title: "Parcels",
						popupInfo: { fieldInfos: [{ fieldName: "STATUS" }] } },
					{ id: "zones", url: `${SVC}/1`, title: "Zones",
						layerDefinition: { definitionExpression: "STATUS = 'open'" } },
				],
			}),
		});
		const report = await impact(ctx, { layer_url: LAYER, field: "STATUS" });
		const paths = report.references.map((r) => `${r.path}:${r.severity}`);
		expect(paths).toContain("operationalLayers[0].popupInfo.fieldInfos[0].fieldName:will_degrade");
		// the other layer's filter names a different field that happens to be called STATUS: not this one
		expect(paths.some((p) => p.includes("operationalLayers[1]"))).toBe(false);
		expect(report.counts.will_break).toBe(0);
		// and a document that only names the other layer is not a reference at all
		const elsewhere = portal({
			[`/content/items/${OTHER}/data`]: () => ({ operationalLayers: [{ url: `${SVC}/1` }] }),
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [{ id: OTHER, title: "Zones map", type: "Web Map" }] }),
			"/search": () => ({ results: [], total: 0 }),
		});
		const only = await impact(elsewhere.ctx, { layer_url: LAYER, field: "STATUS" });
		expect(only.references).toEqual([]);
	});

	it("takes a layer URL, finds the item that owns it, and says so when the dependent list was capped", async () => {
		silence();
		const { ctx } = portal();
		const report = await impact(ctx, { layer_url: `${LAYER}/`, max_items: 1 });
		expect(report.target).toMatchObject({ kind: "layer", item_id: ID, layer_id: 0, service_url: SVC });
		expect(report.checked.dependents).toBe(1);
		expect(report.checked.truncated).toBe(true);
		expect(report.summary).toContain("capped at 1");
	});

	it("finds a map the portal's dependency index does not know about yet, by reading its document", async () => {
		silence();
		// a real portal records no dependency for a map created a minute ago, and search matches metadata, not map
		// content: the only way to see it is to read the documents of the item types that can draw a layer
		const { ctx } = portal({
			[`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ total: 0, list: [] }),
			"/search": () => ({ results: [{ id: MAP, title: "Fresh map", type: "Web Map", owner: "jdoe_gis" }], total: 1 }),
		});
		const report = await impact(ctx, { item_id: ID });
		expect(report.references).toContainEqual(expect.objectContaining({
			item_id: MAP, title: "Fresh map", path: "operationalLayers[0].url", severity: "will_break" }));
		expect(report.checked.scanned).toBeGreaterThan(0);
		// and the same item found twice (dependency record and document) is kept once
		expect(report.references.filter((r) => r.item_id === MAP)).toHaveLength(1);
	});

	it("says plainly when nothing references the target", async () => {
		silence();
		const { ctx } = portal({ [`/content/items/${ID}/dependencies/listDependentsTo`]: () => ({ list: [] }) });
		const report = await impact(ctx, { item_id: ID });
		expect(report.references).toEqual([]);
		expect(report.counts).toEqual({ will_break: 0, will_degrade: 0, informational: 0 });
		expect(report.summary).toContain("Nothing references this item");
	});

	it("refuses a target it cannot measure, instead of answering an empty report", async () => {
		silence();
		const { ctx } = portal();
		await expect(impact(ctx, {})).rejects.toMatchObject({ code: "bad_argument" });
		await expect(impact(ctx, { layer_url: "https://example.com/not-a-service" })).rejects.toMatchObject({ code: "bad_argument" });
	});

	it("walks a document to the exact path, and stops at the depth it was given", () => {
		const doc = { a: [{ b: { c: "needle" } }], d: { e: "needle and more" } };
		expect(findReferences(doc, [{ kind: "item", text: "needle" }]).map((h) => h.path).sort())
			.toEqual(["a[0].b.c", "d.e"]);
		expect(findReferences(doc, [{ kind: "item", text: "needle" }], 1)).toEqual([]);
		// a field name is matched as a whole token, so PARCEL_ID does not match PARCEL_ID_OLD
		expect(findReferences({ f: "PARCEL_ID_OLD" }, [{ kind: "field", text: "PARCEL_ID" }])).toEqual([]);
		expect(findReferences({ f: "PARCEL_ID" }, [{ kind: "field", text: "PARCEL_ID" }])).toHaveLength(1);
	});

	it("reads a layer URL the way the rest of the tools do", () => {
		expect(parseLayerUrl(`${SVC}/0/`)).toEqual({ service: SVC, layerId: 0 });
		expect(parseLayerUrl(`${SVC}?token=x`)).toEqual({ service: SVC, layerId: null });
		expect(() => parseLayerUrl("https://example.com/rest/services/x")).toThrow(/not a feature or map service/);
	});
});
