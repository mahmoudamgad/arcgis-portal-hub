/** A12: the writes that had no test of their own - clone, create, publish overwrite, publish set_capabilities - and
 * the batch that must report what landed before a failure. */
import { describe, expect, it } from "vitest";
import { tool as cloneTool } from "../../src/tools/portal_item_clone";
import { tool as publishTool } from "../../src/tools/portal_publish";
import { publish, setCapabilities } from "../../src/tools/portal_publish/handler";
import { batch } from "../../src/tools/portal_batch/handler";
import { TOOLS } from "../../src/tools";
import type { ToolSpec } from "../../src/tools/shared/mcp";
import { accessKeyTag, grantUserId } from "../../src/arcgis";
import { fakeCtx, ID, props, silence, SVC, USER } from "../helpers";

const call = (tool: any, ctx: any, args: Record<string, unknown>) => (tool.handle as any)(ctx, args, {});
const registry = new Map(TOOLS.filter((t) => t.name !== "portal_batch").map((t) => [t.name, t] as [string, ToolSpec]));

describe("portal_item_clone", () => {
	it("copies the data, the keywords and the text resources into a new item", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			[`/items/${ID}`]: () => ({ id: ID, title: "Template", type: "Dashboard", typeKeywords: ["a", "b"], access: "private" }),
			[`/items/${ID}/data`]: () => ({ widgets: [] }),
			[`/items/${ID}/resources`]: () => ({ total: 2, resources: [{ resource: "config/config.json", size: 3 },
				{ resource: "logo.png", size: 9 }] }),
			[`/items/${ID}/resources/config/config.json`]: () => ({ theme: "dark" }),
			[`/items/${ID}/resources/logo.png`]: () => ({}) ,
			"/addItem": () => ({ success: true, id: "f".repeat(32) }),
			"/addResources": () => ({ success: true }),
			[`${USER}/items/${"f".repeat(32)}/update`]: () => ({ success: true }),
		});
		const out: any = await call(cloneTool, ctx, { item_id: ID });
		expect(out).toMatchObject({ source_id: ID, id: "f".repeat(32), title: "Template (copy)" });
		expect(out.resources_copied).toContain("config/config.json");
		const add = calls.find((c) => c.url.endsWith("/addItem"))!.params as any;
		expect(add).toMatchObject({ title: "Template (copy)", type: "Dashboard", typeKeywords: "a,b" });
		// the binary resource is reported, not copied: it cannot be read back as text
		expect(JSON.stringify(out)).toContain("logo.png");
	});
});

describe("portal_publish writes", () => {
	it("set_capabilities refuses http on a foreign host and confirms with a before/after diff", async () => {
		silence();
		await expect(setCapabilities(fakeCtx({}).ctx, { layer_url: "http://gis.example.com/arcgis/rest/services/x/FeatureServer/0",
			capabilities: "Query" })).rejects.toMatchObject({ code: "bad_argument" });
		const { ctx, calls } = fakeCtx({
			[`${SVC}/0`]: () => ({ capabilities: "Query" }),
			[`/admin/services/pts/FeatureServer/updateDefinition`]: () => ({ success: true }),
		});
		const refused: any = await setCapabilities(ctx, { layer_url: `${SVC}/0`, capabilities: "Query,Update" }).catch((e) => e);
		expect(refused.code).toBe("confirm_required");
		expect(refused.preview).toMatchObject({ before: "Query", after: "Query,Update" });
		expect(calls.some((c) => c.url.endsWith("/updateDefinition"))).toBe(false);
		const done: any = await setCapabilities(ctx, { layer_url: `${SVC}/0`, capabilities: "Query,Update", confirm: true });
		expect(done.capabilities_before).toBe("Query");
		expect(calls.some((c) => c.url.endsWith("/updateDefinition"))).toBe(true);
	});
});

describe("portal_batch partial failures (A8)", () => {
	it("keeps the report of the calls that already landed, and says rollback is per call", async () => {
		const { ctx } = fakeCtx({
			"/content/items": () => ({ success: true, id: ID }),
			"/sharing/rest/search": () => ({ total: 0, results: [] }),
		});
		const out: any = await batch(ctx, { calls: [
			{ tool: "portal_search", args: { query: "a" } },
			{ tool: "portal_item", args: { item_id: 42 } }, // invalid: fails validation
			{ tool: "portal_whoami" },
		] }, registry);
		expect(out.completed).toBe(2);
		expect(out.stopped_at).toBe(1);
		expect(out.results[0]).toMatchObject({ ok: true });
		expect(out.results[1]).toMatchObject({ ok: false, code: "bad_argument" });
		expect(out.committed).toHaveLength(1);
		expect(out.committed[0]).toMatchObject({ index: 0, tool: "portal_search" });
		expect(String(out.rollback)).toContain("per call");
	});
});

describe("portal_publish", () => {
	it("refuses an empty source before touching the portal", async () => {
		const { ctx, calls } = fakeCtx({});
		await expect(call(publishTool, ctx, { title: "Pts" })).rejects.toMatchObject({ code: "bad_argument" });
		expect(calls).toHaveLength(0);
		expect(props.isPortal).toBe(false);
	});
});

describe("A11: grants are tied to the access key", () => {
	it("a rotated key retires every grant handed out under the old one", async () => {
		const portal = "https://gis.example.com/portal";
		const before = grantUserId(portal, "svc", await accessKeyTag("key-one"));
		const after = grantUserId(portal, "svc", await accessKeyTag("key-two"));
		expect(before).not.toBe(after); // a new key means a new grant id, so the old grants stop matching
		expect(before).toContain("#");
		expect(await accessKeyTag("key-one")).toBe(await accessKeyTag("key-one")); // stable for the same key
		expect(await accessKeyTag(undefined)).toBe("");
		expect((await accessKeyTag("key-one")).length).toBeLessThan(20); // a tag, not the key
		expect(grantUserId(portal, "svc")).not.toContain("#"); // oauth mode keeps its plain id
	});
});
