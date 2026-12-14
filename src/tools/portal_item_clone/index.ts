import { z } from "zod";
import { ArcGISError } from "../../arcgis";
import { addItem, addResource, orRemove } from "../shared/items";
import { requireId, userPath } from "../shared/lookup";
import { WRITES, defineTool } from "../shared/mcp";

/**
 * Clone an item with what makes the copy usable: its data, its typeKeywords and its text/JSON resources
 * (config/config.json for Experience Builder). Binary resources (images, fonts) are listed as skipped, not copied.
 */
export const tool = defineTool({
	name: "portal_item_clone",
	title: "Item: clone as a template",
	description: "Copy an item into a new one: its JSON data, typeKeywords (so an Experience Builder app or a Dashboard "
		+ "opens in the right editor) and its text/JSON file resources (config/config.json for ExB), up to "
		+ "max_resources. Binary resources are skipped and reported. Use it to start a dashboard or an app from a "
		+ "template you built by hand, then point its layers at other data.",
	schema: z.object({
		item_id: z.string().describe("32-character id of the item to copy"),
		title: z.string().optional().describe("Title of the copy; default '<original> (copy)'"),
		folder: z.string().optional().describe("Folder name or id for the copy; omit for the root folder"),
		access: z.enum(["private", "org", "public"]).optional().describe("Default: the original's sharing level"),
		copy_resources: z.boolean().optional().describe("Default true"),
		max_resources: z.number().int().min(0).max(100).optional().describe("Default 50"),
	}),
	annotations: WRITES,
	handle: async (ctx, args) => {
		const sourceId = requireId(args.item_id);
		const source = await ctx.request(`${userPath(ctx)}/items/${sourceId}`);
		if (!source?.id) throw new ArcGISError("The item to copy was not found.", "not_found");
		let data: unknown;
		try {
			data = await (ctx.get ?? ctx.request)(`${userPath(ctx)}/items/${sourceId}/data`);
		} catch {
			data = undefined; // an item without JSON data (a file, a service) is still worth copying
		}
		const typeKeywords = Array.isArray(source.typeKeywords) ? source.typeKeywords.join(",") : source.typeKeywords;
		const created = await addItem(ctx, args.folder, {
			title: args.title ?? `${source.title ?? "Untitled"} (copy)`,
			type: source.type,
			text: data === undefined ? undefined : JSON.stringify(data),
			tags: Array.isArray(source.tags) ? source.tags.join(",") : source.tags,
			snippet: source.snippet,
			description: source.description,
			typeKeywords,
			access: args.access ?? source.access ?? "private",
		});

		const copied: string[] = [];
		const skipped: string[] = [];
		if (args.copy_resources !== false) {
			await orRemove(ctx, [created.id], async () => {
				const limit = args.max_resources ?? 50;
				const listing = await (ctx.get ?? ctx.request)(`${userPath(ctx)}/items/${sourceId}/resources`, { num: limit });
				for (const entry of (listing?.resources ?? []).slice(0, limit)) {
					const name: string = entry.resource;
					try {
						const body = await (ctx.get ?? ctx.request)(`${userPath(ctx)}/items/${sourceId}/resources/${name}`);
						if (body === null || typeof body !== "object") {
							skipped.push(name); // binary or non-JSON: needs a multipart copy of the original bytes
							continue;
						}
						await addResource(ctx, created.id, name, JSON.stringify(body));
						copied.push(name);
					} catch {
						skipped.push(name);
					}
				}
				return copied;
			});
		}
		return {
			source_id: sourceId,
			id: created.id,
			title: args.title ?? `${source.title ?? "Untitled"} (copy)`,
			type: source.type,
			resources_copied: copied,
			resources_skipped: skipped,
			item_page: `${ctx.props.portal.replace(/\/+$/, "")}/home/item.html?id=${created.id}`,
		};
	},
});
