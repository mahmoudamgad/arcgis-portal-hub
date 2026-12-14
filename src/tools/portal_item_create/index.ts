import { z } from "zod";
import { addItem, addResource, orRemove } from "../shared/items";
import { WRITES, defineTool } from "../shared/mcp";

/** The typeKeywords each item type needs to open in its own editor (Experience Builder refuses an item without one). */
const TYPE_KEYWORDS: Record<string, string> = {
	Dashboard: "Dashboard",
	"Web Map": "Web Map",
	"Web Mapping Application": "ExB Experience",
	"Web Experience": "ExB Experience",
	"Feature Collection": "Feature Collection",
};

export const tool = defineTool({
	name: "portal_item_create",
	title: "Item: create",
	description: "Create an item of any type from JSON, with optional file resources written in the same call: "
		+ "type (e.g. 'Dashboard', 'Web Map', 'Web Mapping Application' for Experience Builder, 'Feature Collection'), "
		+ "title, text (the item's JSON), tags, snippet, description, type_keywords, folder, access, and resources "
		+ "[{name: 'config/config.json', text: <object or string>}]. Resources are uploaded as files (multipart addResources), "
		+ "which is what keeps an Experience Builder config intact. If a resource fails, the new item is deleted again.",
	schema: z.object({
		type: z.string().describe("ArcGIS item type, e.g. 'Dashboard', 'Web Map', 'Web Mapping Application'"),
		title: z.string().describe("Item title"),
		text: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional()
			.describe("The item's JSON (object, array or JSON string)"),
		tags: z.array(z.string()).optional(),
		snippet: z.string().optional(),
		description: z.string().optional(),
		type_keywords: z.string().optional().describe("Comma-separated; defaults by item type (ExB gets 'ExB Experience')"),
		url: z.string().optional().describe("For items that point at a service or app URL"),
		folder: z.string().optional().describe("Folder name or id; omit for the root folder"),
		access: z.enum(["private", "org", "public"]).optional().describe("Default private"),
		resources: z.array(z.object({
			name: z.string().describe("Resource path, e.g. 'config/config.json'"),
			text: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]),
			access: z.enum(["private", "inherit"]).optional(),
		})).optional().describe("File resources to write right after the item is created"),
	}),
	annotations: WRITES,
	handle: async (ctx, args) => {
		const text = args.text === undefined ? undefined
			: typeof args.text === "string" ? args.text : JSON.stringify(args.text);
		const created = await addItem(ctx, args.folder, {
			title: args.title,
			type: args.type,
			text,
			tags: args.tags?.join(","),
			snippet: args.snippet,
			description: args.description,
			typeKeywords: args.type_keywords ?? TYPE_KEYWORDS[args.type] ?? "",
			url: args.url,
			access: args.access ?? "private",
		});
		const written = await orRemove(ctx, [created.id], async () => {
			const names: string[] = [];
			for (const resource of args.resources ?? []) {
				const body = typeof resource.text === "string" ? resource.text : JSON.stringify(resource.text);
				await addResource(ctx, created.id, resource.name, body, resource.access);
				names.push(resource.name);
			}
			return names;
		});
		return {
			id: created.id,
			title: args.title,
			type: args.type,
			access: args.access ?? "private",
			resources: written,
			item_page: `${ctx.props.portal.replace(/\/+$/, "")}/home/item.html?id=${created.id}`,
		};
	},
});
