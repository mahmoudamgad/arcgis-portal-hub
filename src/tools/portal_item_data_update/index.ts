import { z } from "zod";
import { confirm } from "../shared/mcp";
import { requireId, userPath } from "../shared/lookup";
import { WRITES, defineTool } from "../shared/mcp";
import { audit, requireConfirm } from "../shared/safety";
import { backupData, refuseTruncated } from "../shared/items";

export const tool = defineTool({
	name: "portal_item_data_update",
	title: "Item: write its JSON",
	description: "Replace an item's data document (the JSON a Dashboard, Web Map, Experience Builder app, Web Scene or "
		+ "Feature Collection is made of). ArcGIS has no separate updateData operation: the JSON goes through the update "
		+ "operation's `text` parameter. The whole document is replaced, so read it first (portal_item action=data), "
		+ "change what you need and send it back. For an Experience Builder app the config in "
		+ "resources config/config.json is separate: write that with portal_item_resources.",
	schema: z.object({
		item_id: z.string().describe("32-character item id"),
		data: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())])
			.describe("The complete item data: object, array or JSON string"),
		owner: z.string().optional().describe("Item owner, if it is not the signed-in user"),
		confirm,
	}),
	annotations: WRITES,
	handle: async (ctx, args) => {
		const text = typeof args.data === "string" ? args.data : JSON.stringify(args.data);
		// the whole document is replaced: a truncated read sent back would delete everything after the cut. Checked
		// before the JSON parse, because a cut document is also invalid JSON and that is the less useful answer.
		refuseTruncated(text, "data");
		if (typeof args.data === "string") JSON.parse(text); // a malformed string is refused before it is sent
		const current = await ctx.request(`${userPath(ctx, args.owner)}/items/${requireId(args.item_id)}/data`).catch(() => null);
		const before = current === null ? null : JSON.stringify(current).length;
		requireConfirm(args.confirm, `Replace the data of item ${args.item_id}`,
			{ item_id: args.item_id, before_chars: before, after_chars: text.length },
			"The whole document is replaced. The current one is saved first as an item resource (backup-*.json) so it can be put back.");
		const backup = await backupData(ctx, args.item_id, current);
		const result = await ctx.request(`${userPath(ctx, args.owner)}/items/${requireId(args.item_id)}/update`, { text });
		audit(ctx.props, { tool: "portal_item_data_update", action: "update", target: args.item_id, ok: Boolean(result?.success ?? true),
			details: { before_chars: before, after_chars: text.length, backup } });
		return { item_id: args.item_id, success: result?.success ?? true, before_chars: before, after_chars: text.length, backup, result };
	},
});
