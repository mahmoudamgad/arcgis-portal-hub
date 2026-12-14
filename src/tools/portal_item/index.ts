import { z } from "zod";
import { confirm, defineTool, DESTRUCTIVE } from "../shared/mcp";
import { EXPORT_FORMATS, exportItem, item, itemWrite, jobStatus, suggestMetadata } from "./handler";

export const tool = defineTool({
	name: "portal_item",
	title: "Item: read and manage",
		description: "One item by id: read it (get, data, dependencies, job_status, suggest_metadata) or change it (update, move, protect, unprotect, delete, export). Use portal_search first when you only have a title.",
	schema: z.object({
		item_id: z.string().describe("32-character item id"),
		action: z.enum(["get", "data", "update", "move", "protect", "unprotect", "delete", "dependencies", "export",
			"job_status", "suggest_metadata"]).optional().describe("Default get"),
		properties: z.record(z.string(), z.unknown()).optional().describe("For update"),
		data: z.unknown().optional().describe("For update: the item's JSON (e.g. a web map)"),
		folder: z.string().optional().describe("For move: folder name or id; omit for root"),
		permanent: z.boolean().optional().describe("For delete: skip the recycle bin"),
		max_chars: z.number().int().min(500).max(100000).optional().describe("For data; default 20000"),
		format: z.enum(Object.keys(EXPORT_FORMATS) as [string, ...string[]]).optional().describe("For export"),
		title: z.string().optional().describe("For export: title of the new item"),
		layers: z.array(z.number().int().min(0)).optional().describe("For export: layer ids to include; default all"),
		wait: z.boolean().optional().describe("For export: default true, wait for the job (up to a minute)"),
		job_id: z.string().optional().describe("For job_status: the job id a publish or export returned"),
		job_type: z.enum(["publish", "export"]).optional().describe("For job_status; default publish"),
		apply: z.boolean().optional().describe("For suggest_metadata: write the suggestion to the item"),
		confirm,
	}),
	annotations: DESTRUCTIVE,
	// the actions that only read: a read-only deployment lists these and refuses the rest
	readActions: ["get", "data", "dependencies", "job_status", "suggest_metadata"],
	defaultAction: "get",
	// a read action that still writes when a flag is set
	writesAnyway: (args: any) => args?.action === "suggest_metadata" && args?.apply === true,
	handle: (ctx, args) => {
		const action = args.action ?? "get";
		if (action === "get" || action === "data") return item(ctx, { ...args, action });
		if (action === "export") return exportItem(ctx, args);
		if (action === "job_status") return jobStatus(ctx, args);
		if (action === "suggest_metadata") return suggestMetadata(ctx, args);
		return itemWrite(ctx, { ...args, action });
	},
});
