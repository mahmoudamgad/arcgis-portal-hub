import { describe, expect, it } from "vitest";
import { solutions } from "../../src/tools/portal_solutions/handler";
import { fakeCtx, ID, ID2, props } from "../helpers";

// The item and data shapes are those of public Solution items read from ArcGIS Online in 2026-12 (templates owned by
// arcgis_solutions, and deployments); see portal_solutions/handler.ts.
const template = { id: ID, title: "Citizen Problem Reporter", type: "Solution", owner: "arcgis_solutions", snippet: "Solicit non-emergency requests",
	typeKeywords: ["ArcGIS Solution", "Solution", "solutionid-abc123", "solutionversion-2.1", "Template"],
	properties: { schemaVersion: 3, learnMoreUrl: "https://doc.arcgis.com/x", demoURL: "https://demo.example", releaseNotes: "https://notes.example",
		dataDictionaryURL: "https://dict.example" } };
const deployment = { id: ID2, title: "Citizen Problem Reporter", type: "Solution", owner: "jdoe_gis",
	typeKeywords: ["Deployed", "Solution", "solutionid-xyz", "solutionversion-2.1"], properties: { schemaVersion: 3 } };

describe("portal_solutions", () => {
	it("search looks in Esri's catalogue, most viewed first; with text, by relevance", async () => {
		const { ctx, calls } = fakeCtx({ "/search": () => ({ total: 1, nextStart: -1, results: [template] }) });
		const out: any = await solutions(ctx, {});
		expect(calls[0].params).toEqual({ q: 'type:"Solution" AND typekeywords:"Template" AND owner:arcgis_solutions', num: 20, start: 1, sortField: "numViews",
			sortOrder: "desc" });
		expect(out).toMatchObject({ catalogue: "Esri's ArcGIS Solutions", total: 1, count: 1, next_start: null });
		expect(out.solutions[0]).toMatchObject({ id: ID, title: "Citizen Problem Reporter", version: "2.1", solution_id: "abc123", learn_more: "https://doc.arcgis.com/x",
			demo: "https://demo.example" });
		await solutions(ctx, { query: 'pothole "reporting"', max_items: 99, start: 21 });
		expect(calls[1].params).toMatchObject({ q: 'type:"Solution" AND typekeywords:"Template" AND owner:arcgis_solutions AND (pothole  reporting )', num: 50,
			start: 21, sortField: "" });
		// a portal lists the templates it holds, whoever owns them
		const portal = fakeCtx({ "/search": () => ({ results: [] }) }, { ...props, isPortal: true });
		await solutions(portal.ctx, {});
		expect(portal.calls[0].params.q).toBe('type:"Solution" AND typekeywords:"Template"');
	});

	it("describe a template: what it would create, by type, and how to deploy it", async () => {
		const { ctx } = fakeCtx({ [`/content/items/${ID}`]: () => template, [`/content/items/${ID}/data`]: () => ({ metadata: { version: "2.1" }, templates: [
			{ itemId: "t1", type: "Feature Service", item: { title: "Requests" }, dependencies: [], groups: [], estimatedDeploymentCostFactor: 5 },
			{ itemId: "t2", type: "Web Map", item: { title: "Requests map" }, dependencies: ["t1"], groups: ["t4"] },
			{ itemId: "t3", type: "Dashboard", item: { title: "Requests dashboard" }, dependencies: ["t2", "t1"], groups: [] },
			{ itemId: "t5", type: "Web Map", item: { title: "Manager map" }, dependencies: ["t1"], groups: [] },
			{ itemId: "t4", type: "Group", item: { title: "Requests team" }, dependencies: [], groups: [] }] }) });
		const out: any = await solutions(ctx, { action: "describe", item_id: ID });
		expect(out).toMatchObject({ state: "template", items_total: 5, by_type: { "Web Map": 2, "Feature Service": 1, Dashboard: 1, Group: 1 },
			release_notes: "https://notes.example", data_dictionary: "https://dict.example" });
		expect(Object.keys(out.by_type)[0]).toBe("Web Map"); // the most numerous type first
		expect(out.items[2]).toEqual({ type: "Dashboard", title: "Requests dashboard", depends_on: 2 }); // a template's item ids are placeholders: not shown
		expect(out.deploy).toMatch(/Apps > Solutions/);
		expect(out.note).toMatch(/not done by this tool/);
	});

	it("describe a deployment: the real items it is made of; deployed lists those of the organization", async () => {
		const real = "1".repeat(32);
		const { ctx, calls } = fakeCtx({ [`/content/items/${ID2}`]: () => deployment, "/search": () => ({ total: 1, results: [deployment] }),
			[`/content/items/${ID2}/data`]: () => ({ templates: [{ type: "Web Map", itemId: real, dependencies: ["x"], groups: [] }, { type: "Group", itemId: "g1", dependencies: [], groups: [] }] }) });
		const out: any = await solutions(ctx, { action: "describe", item_id: ID2 });
		expect(out).toMatchObject({ state: "deployed", items_total: 2 });
		expect(out.items).toEqual([{ type: "Web Map", title: null, id: real, item_url: `https://www.arcgis.com/home/item.html?id=${real}`, depends_on: 1 },
			{ type: "Group", title: null, id: "g1", depends_on: 0 }]);
		expect(out.deploy).toBeUndefined();
		const list: any = await solutions(ctx, { action: "deployed" });
		expect(calls.at(-1)!.params).toMatchObject({ q: 'type:"Solution" AND typekeywords:"Deployed" AND orgid:ORG', sortField: "modified" });
		expect(list.solutions[0]).toMatchObject({ id: ID2, version: "2.1" });
	});

	it("refuses what is not a Solution, a title in place of an id, and an unknown action", async () => {
		const { ctx } = fakeCtx({ [`/content/items/${ID}`]: () => ({ id: ID, type: "Web Map" }) });
		await expect(solutions(ctx, { action: "describe", item_id: ID })).rejects.toThrow(/is a Web Map, not a Solution/);
		await expect(solutions(ctx, { action: "describe", item_id: "Citizen Problem Reporter" })).rejects.toMatchObject({ code: "bad_argument" });
		await expect(solutions(ctx, { action: "deploy" as any })).rejects.toMatchObject({ code: "bad_action" });
	});
});
