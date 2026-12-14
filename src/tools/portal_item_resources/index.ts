import { z } from "zod";
import { addResource } from "../shared/items";
import { requireId, userPath } from "../shared/lookup";
import { DESTRUCTIVE, WRITES, confirm, defineTool } from "../shared/mcp";
import { audit, requireConfirm } from "../shared/safety";

/** Reads go through GET when the context has it (token in a header), writes stay POST. */
function read(ctx: { get?: (url: string, params?: Record<string, unknown>) => Promise<any>;
	request: (url: string, params?: Record<string, unknown>) => Promise<any> },
	url: string, params: Record<string, unknown> = {}) {
	return (ctx.get ?? ctx.request)(url, params);
}

export const tool = defineTool({
	name: "portal_item_resources",
	title: "Item: file resources",
	description: "The files an item carries: list (names, sizes, dates) | get (one resource, parsed as JSON when it is "
		+ "JSON) | add (write or replace a resource: 'config/config.json' for an Experience Builder app, an app config, "
		+ "a template, an image path under /resources) | delete (one resource). Writes are uploaded as files (multipart "
		+ "addResources), because ArcGIS sanitizes a resource sent as plain text like HTML and can break the JSON, which "
		+ "left Experience Builder apps the builder could not open.",
	schema: z.object({
		item_id: z.string().describe("32-character item id"),
		action: z.enum(["list", "get", "add", "delete"]).describe("list | get | add | delete"),
		name: z.string().optional().describe("Resource path for get/add/delete, e.g. 'config/config.json'"),
		text: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional()
			.describe("For add: the resource body (object, array or text)"),
		access: z.enum(["private", "inherit"]).optional().describe("For add; default inherit (follows the item)"),
		owner: z.string().optional().describe("Item owner, if it is not the signed-in user"),
		num: z.number().int().min(1).max(1000).optional().describe("For list; default 200"),
		confirm,
	}),
	annotations: DESTRUCTIVE,
	// the actions that only read: a read-only deployment lists these and refuses the rest
	readActions: ["list", "get"],
	handle: async (ctx, args) => {
		const id = requireId(args.item_id);
		if (args.action === "list") {
			const listing = await read(ctx, `${userPath(ctx, args.owner)}/items/${id}/resources`, { num: args.num ?? 200 });
			return { item_id: id, total: listing?.total ?? 0,
				resources: (listing?.resources ?? []).map((r: any) => ({ name: r.resource, size: r.size, created: r.created })) };
		}
		if (!args.name) throw new Error("name is required for get, add and delete");
		const name = args.name.replace(/^\/+/, "");
		if (args.action === "get") {
			const body = await read(ctx, `${userPath(ctx, args.owner)}/items/${id}/resources/${name}`);
			return { item_id: id, name, resource: body };
		}
		if (args.action === "add") {
			if (args.text === undefined) throw new Error("text is required for add");
			const body = typeof args.text === "string" ? args.text : JSON.stringify(args.text);
			// an add replaces a resource the app may be running on: it is confirmed like any other write
			requireConfirm(args.confirm, `Writing the resource ${name} on item ${id}`, { item_id: id, name,
				bytes: body.length, access: args.access ?? "inherit" }, "An existing resource with this name is replaced.");
			await addResource(ctx, id, name, body, args.access);
			audit(ctx.props, { tool: "portal_item_resources", action: "add", target: `${id}/${name}`, ok: true });
			return { item_id: id, name, written: true, bytes: body.length };
		}
		requireConfirm(args.confirm, `Deleting the resource ${name} from item ${id}`, { item_id: id, name },
			"Deleting a resource an app loads (config/config.json) breaks the app.");
		const result = await ctx.request(`${userPath(ctx, args.owner)}/items/${id}/removeResources`, { resources: name });
		audit(ctx.props, { tool: "portal_item_resources", action: "delete", target: `${id}/${name}`, ok: true });
		return { item_id: id, name, deleted: true, result };
	},
});
