/** The demo: it answers from the sample dataset, refuses every other host, and exposes reads only. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_PORTAL } from "../src/demo/dataset";
import { demoFetch, installDemoFetch, whereClause } from "../src/demo/fetch";
import { DEMO_POLICY, DEMO_PROPS, DEMO_TOOLS, invokeDemoTool } from "../src/demo/server";

let restore: () => void = () => undefined;
beforeAll(() => { restore = installDemoFetch(); });
afterAll(() => { restore(); });

const ITEM = "a1b2c3d4e5f60718293a4b5c6d7e8f01";
const CLOSURES = "c3d4e5f60718293a4b5c6d7e8f011223";

describe("the demo fetch", () => {
	it("answers the sample portal's own endpoints", async () => {
		const self = await (await demoFetch(`${DEMO_PORTAL}/sharing/rest/portals/self`)).json() as any;
		expect(self.isPortal).toBe(true);
		expect(self.currentVersion).toBe("11.5");
	});

	it("refuses any other host, so a sample item's URL cannot reach out", async () => {
		const res = await demoFetch("https://www.arcgis.com/sharing/rest/search");
		expect(res.status).toBe(403);
		const body = await res.json() as any;
		expect(body.error.message).toContain("no credentials and no network");
	});

	it("refuses a where clause it cannot parse instead of answering with everything", async () => {
		expect(() => whereClause("ZONING @@ 'AG'")).toThrow(/unexpected/);
	});

	it("answers a where clause the dataset can serve", () => {
		const predicate = whereClause("ZONING = 'AG' AND ACRES > 20");
		expect(predicate({ ZONING: "AG", ACRES: 42.5 })).toBe(true);
		expect(predicate({ ZONING: "AG", ACRES: 15.3 })).toBe(false);
	});
});

describe("the demo tools", () => {
	it("exposes read tools only", () => {
		expect(DEMO_POLICY.readOnly).toBe(true);
		expect(DEMO_TOOLS).not.toContain("portal_layer");
		expect(DEMO_TOOLS).not.toContain("portal_publish");
	});

	it("whoami, search, item, layer, audit and groups all answer", async () => {
		const who = await invokeDemoTool("portal_whoami", {});
		expect(who.ok).toBe(true);
		const search = await invokeDemoTool("portal_search", { max_items: 5 });
		expect(search.ok && (search.data as any).total).toBeGreaterThan(0);
		const item = await invokeDemoTool("portal_item", { action: "get", item_id: ITEM });
		expect(item.ok).toBe(true);
		const rows = await invokeDemoTool("portal_layer_read", { action: "query", target: ITEM, where: "ZONING = 'AG'" });
		expect(rows.ok && (rows.data as any).count).toBe(3);
		const audit = await invokeDemoTool("portal_audit", { action: "public", scope: "org" });
		expect(audit.ok).toBe(true);
		const groups = await invokeDemoTool("portal_groups", { action: "get", group: "GIS Editors" });
		expect(groups.ok).toBe(true);
	});

	it("flags the public layer anyone can edit, which is the point of the audit", async () => {
		const audit = await invokeDemoTool("portal_audit", { action: "public", scope: "org" });
		expect(audit.ok).toBe(true);
		const data = audit.ok ? (audit.data as any) : {};
		expect(data.editable_by_anyone).toBeGreaterThan(0);
	});

	it("refuses a write tool by name, and sends nothing", async () => {
		const write = await invokeDemoTool("portal_layer", { action: "add_field", target: ITEM });
		expect(write.ok).toBe(false);
		expect(write.ok === false && write.code).toBe("tool_not_allowed");
	});

	it("acts as a user that is not a real account", () => {
		expect(DEMO_PROPS.username).toBe("demo.gis");
		expect(DEMO_PROPS.portal).toContain(".invalid");
		expect(CLOSURES).toHaveLength(32);
	});
});
