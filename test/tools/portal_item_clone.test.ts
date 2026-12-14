import { describe, expect, it } from "vitest";
import { tool } from "../../src/tools/portal_item_clone/index";
import { fakeCtx, ID, ID2, USER } from "../helpers";

const run = (ctx: any, args: any) => (tool as any).handle(ctx, args);

describe("portal_item_clone", () => {
	it("copies an item when the user-content endpoint answers {item:{...}} (the real shape)", async () => {
		const { ctx } = fakeCtx({
			[`${USER}/items/${ID}`]: () => ({ item: { id: ID, title: "Template", type: "Web Map",
				typeKeywords: ["a", "b"], tags: ["t"], access: "private" } }),
			[`${USER}/items/${ID}/data`]: () => ({ operationalLayers: [] }),
			[`${USER}/items/${ID}/resources`]: () => ({ resources: [] }),
			[`${USER}/addItem`]: () => ({ success: true, id: ID2 }),
		});
		const out: any = await run(ctx, { item_id: ID });
		expect(out.id).toBe(ID2);
		expect(out.title).toBe("Template (copy)");
		expect(out.type).toBe("Web Map");
	});

	it("still fails cleanly when the item really is missing", async () => {
		const { ctx } = fakeCtx({ [`${USER}/items/${ID}`]: () => ({ error: { code: 400 } }) });
		await expect(run(ctx, { item_id: ID })).rejects.toMatchObject({ code: "not_found" });
	});
});
