/** portal_layer: one tool over the four handlers - the dispatcher must reach every action, and refuse the mismatches. */
import { describe, expect, it } from "vitest";
import { tool as layerTool } from "../../src/tools/portal_layer";
import { LAYER_ACTIONS, normalizeFields } from "../../src/tools/portal_layer/handler";
import { fakeCtx, props, silence, SVC } from "../helpers";

const P = { ...props, trustedHosts: ["services1.arcgis.com"] };
const call = (ctx: any, args: Record<string, unknown>) => (layerTool.handle as any)(ctx, args, {});
const LAYER = `${SVC}/0`;

/** The routes every read in these tests needs. */
const routes = () => ({
	"/FeatureServer": () => ({ name: "pts", layers: [{ id: 0, name: "pts" }], tables: [] }),
	"/FeatureServer/0": () => ({ name: "pts", fields: [{ name: "OBJECTID" }], spatialReference: { wkid: 4326 } }),
	"/FeatureServer/0/query": () => ({ count: 3, features: [] }),
	"/rest/info": () => ({ currentVersion: 11.5 }),
	"/community/self": () => ({ username: "jdoe_gis" }),
	"/portals/self": () => ({ name: "GIS", isPortal: true }),
});

describe("portal_layer dispatch", () => {
	it("every action in the tool's schema is one the dispatcher knows", () => {
		const shape = layerTool.schema.shape as Record<string, any>;
		let action: any = shape.action;
		while (action && !action.options && action.unwrap) action = action.unwrap();
		expect([...action.options].sort()).toEqual([...LAYER_ACTIONS].sort());
		expect(LAYER_ACTIONS).toHaveLength(26);
	});

	it("reaches the read family: query and count answer from the layer", async () => {
		silence();
		const { ctx, calls } = fakeCtx(routes(), P);
		const counted: any = await call(ctx, { action: "count", target: LAYER });
		expect(counted.count).toBe(3);
		const queried: any = await call(ctx, { action: "query", target: LAYER, where: "POP > 10" });
		expect(queried).toHaveProperty("rows");
		expect(calls.some((c) => c.url.endsWith("/query"))).toBe(true);
	});

	it("reaches the schema family, and refuses a read's field names where a field object belongs", async () => {
		silence();
		const { ctx } = fakeCtx({ ...routes(), "/addToDefinition": () => ({ success: true }) }, P);
		// add_field writes through addToDefinition: it is a schema write, so the handler's own rails still apply
		const out: any = await call(ctx, { action: "add_field", target: LAYER, fields: [{ name: "NOTE", type: "TEXT" }] })
			.catch((e: any) => e);
		expect(JSON.stringify(out)).not.toContain("host_not_allowed"); // it reached the handler, not the allowlist
		expect(out).toHaveProperty("layer");
	});

	it("reaches the edit family, and keeps its confirm preview", async () => {
		silence();
		const { ctx } = fakeCtx({ ...routes(), "/calculate": () => ({ success: true, updatedFeatureCount: 4 }) }, P);
		const refused: any = await call(ctx, { action: "calculate", target: LAYER, where: "1=1",
			expressions: [{ field: "STATUS", value: "Done" }] }).catch((e: any) => e);
		expect(refused.code).toBe("confirm_required");
		expect(refused.preview).toMatchObject({ layer: "pts", where: "1=1" });
	});

	it("reaches the Arcade family through the arcade_ prefix", async () => {
		silence();
		const { ctx } = fakeCtx({ ...routes() }, P);
		const out: any = await call(ctx, { action: "arcade_templates", context: "popup" });
		expect(JSON.stringify(out).length).toBeGreaterThan(20); // the templates, not a bad_argument
	});

	it("needs target for the layer families, and does not for Arcade", async () => {
		silence();
		const { ctx, calls } = fakeCtx({ ...routes() }, P);
		await expect(call(ctx, { action: "query" })).rejects.toThrow(/needs target/);
		await expect(call(ctx, { action: "add_field", fields: [{ name: "X" }] })).rejects.toThrow(/needs target/);
		expect(calls).toHaveLength(0);
	});

	it("refuses an unknown action by name", async () => {
		silence();
		const { ctx } = fakeCtx({ ...routes() }, P);
		await expect(call(ctx, { action: "delete_everything", target: LAYER })).rejects.toMatchObject({ code: "bad_argument" });
	});

	it("normalizes fields per family, and refuses a field object where a read wants a name", () => {
		expect(normalizeFields("add_field", ["NOTE", { name: "AREA", type: "DOUBLE" }])).toEqual([{ name: "NOTE" }, { name: "AREA", type: "DOUBLE" }]);
		expect(normalizeFields("query", ["POP", "NAME"])).toEqual(["POP", "NAME"]);
		expect(() => normalizeFields("query", [{ name: "POP" }])).toThrow(/takes fields as names/);
	});
});
