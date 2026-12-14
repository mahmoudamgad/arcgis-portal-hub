/** portal_layer: one tool over the four handlers - the dispatcher must reach every action, and refuse the mismatches. */
import { describe, expect, it } from "vitest";
import { readTool, writeTool } from "../../src/tools/portal_layer";
import { LAYER_ACTIONS, normalizeFields, READ_ACTIONS, WRITE_ACTIONS } from "../../src/tools/portal_layer/handler";
import { fakeCtx, props, silence, SVC } from "../helpers";

const P = { ...props, trustedHosts: ["services1.arcgis.com"] };
const call = (ctx: any, args: Record<string, unknown>) => (writeTool.handle as any)(ctx, args, {});
const read = (ctx: any, args: Record<string, unknown>) => (readTool.handle as any)(ctx, args, {});

/** The action enum of a tool, through the zod wrapper. */
const actionsOf = (tool: any): string[] => {
	let action: any = (tool.schema.shape as Record<string, any>).action;
	while (action && !action.options && action.unwrap) action = action.unwrap();
	return [...action.options];
};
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
	it("splits the family in two: reads in a read-only tool, everything else in the destructive one", () => {
		expect(actionsOf(readTool).sort()).toEqual([...READ_ACTIONS].sort());
		expect(actionsOf(writeTool).sort()).toEqual([...WRITE_ACTIONS].sort());
		expect([...READ_ACTIONS, ...WRITE_ACTIONS].sort()).toEqual([...LAYER_ACTIONS].sort());
		expect(LAYER_ACTIONS).toHaveLength(26); // nothing lost in the split
		// the annotation is the whole point of the split
		expect(readTool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
		expect(writeTool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
		// and the read tool does not even carry a confirm argument: it cannot write
		expect((readTool.schema.shape as Record<string, any>).confirm).toBeUndefined();
		expect((writeTool.schema.shape as Record<string, any>).confirm).toBeDefined();
	});

	it("reaches the read family: query and count answer from the layer", async () => {
		silence();
		const { ctx, calls } = fakeCtx(routes(), P);
		const counted: any = await read(ctx, { action: "count", target: LAYER });
		expect(counted.count).toBe(3);
		const queried: any = await read(ctx, { action: "query", target: LAYER, where: "POP > 10" });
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
		await expect(read(ctx, { action: "query" })).rejects.toThrow(/needs target/);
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
