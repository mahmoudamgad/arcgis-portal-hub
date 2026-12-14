/** A4 + A9: a whole-document write is backed up and confirmed; a service-wide change confirms with a diff. */
import { describe, expect, it } from "vitest";
import { tool as dataUpdate } from "../../src/tools/portal_item_data_update";
import { tool as layerSchema } from "../../src/tools/portal_layer_schema";
import { setCapabilities } from "../../src/tools/portal_publish/handler";
import { fakeCtx, ID, props } from "../helpers";

const P = { ...props, portal: "https://gis.example.com/portal" };
const SVC = "https://gis.example.com/server/rest/services/X/FeatureServer";
const call = (tool: any, ctx: any, args: Record<string, unknown>) => (tool.handle as any)(ctx, args, {});

describe("A4: replacing a whole JSON document", () => {
	const routes = (data: any) => ({
		[`/items/${ID}/data`]: () => data,
		[`/items/${ID}/update`]: () => ({ success: true }),
		[`/items/${ID}/addResources`]: () => ({ success: true, resource: { resourceName: "backup.json" } }),
	});

	it("refuses a truncated read instead of deleting everything after the cut", async () => {
		const { ctx, calls } = fakeCtx(routes({ widgets: [] }), P);
		await expect(call(dataUpdate, ctx, { item_id: ID, data: '{"widgets":[{"id":"a"}... [4812 more chars]', confirm: true }))
			.rejects.toMatchObject({ code: "truncated_document" });
		expect(calls.some((c) => c.url.endsWith("/update"))).toBe(false);
	});

	it("confirms with the before/after size and keeps the old document as a resource", async () => {
		const { ctx, calls } = fakeCtx(routes({ widgets: [{ id: "a" }] }), P);
		await expect(call(dataUpdate, ctx, { item_id: ID, data: { widgets: [] } })).rejects.toMatchObject({ code: "confirm_required" });
		const out: any = await call(dataUpdate, ctx, { item_id: ID, data: { widgets: [] }, confirm: true });
		expect(out.before_chars).toBeGreaterThan(0);
		expect(out.after_chars).toBe(JSON.stringify({ widgets: [] }).length);
		const backupCall = calls.find((c) => c.url.endsWith("/addResources"));
		expect(backupCall).toBeDefined();
		expect(String((backupCall!.params as any).fileName)).toMatch(/^backup-.*\.json$/);
		expect(out.backup).toMatch(/^backup-.*\.json$/);
	});
});

describe("A9: service-wide changes confirm with a diff", () => {
	it("layer capabilities need confirm and report before/after", async () => {
		const { ctx, calls } = fakeCtx({
			[`${SVC}`]: () => ({ capabilities: "Query", layers: [{ id: 0, name: "pts" }], tables: [] }),
			[`${SVC}/0`]: () => ({ name: "pts", fields: [], capabilities: "Query" }),
			[`${SVC}/admin/updateDefinition`]: () => ({ success: true }),
			[`${SVC}/0/admin/updateDefinition`]: () => ({ success: true }),
		}, P);
		await expect(call(layerSchema, ctx, { action: "capabilities", target: `${SVC}/0`, capabilities: "Query,Create" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		expect(calls.some((c) => c.url.includes("updateDefinition"))).toBe(false);
	});

	it("set_capabilities needs confirm too", async () => {
		const { ctx, calls } = fakeCtx({ [`${SVC}/0`]: () => ({ capabilities: "Query" }),
			[`${SVC}/0/updateDefinition`]: () => ({ success: true }) }, P);
		await expect(setCapabilities(ctx, { layer_url: `${SVC}/0`, capabilities: "Query,Create" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		expect(calls.some((c) => c.url.includes("updateDefinition"))).toBe(false);
	});
});
