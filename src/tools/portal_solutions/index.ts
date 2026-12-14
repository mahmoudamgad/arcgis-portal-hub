import { z } from "zod";
import { defineTool, READ_ONLY } from "../shared/mcp";
import { solutions } from "./handler";

export const tool = defineTool({
	name: "portal_solutions",
	title: "ArcGIS Solutions",
		description: "ArcGIS Solutions, read only: search (Esri's catalogue), describe (the items a solution would create, or the items a deployment is made of), deployed (what is deployed in the org). Deploying happens in the Solutions app.",
	schema: z.object({
		action: z.enum(["search", "describe", "deployed"]).optional().describe("Default search"),
		query: z.string().optional().describe("search / deployed: text, e.g. \"pothole reporting\""),
		item_id: z.string().optional().describe("describe: the Solution item's id"),
		max_items: z.number().int().min(1).max(50).optional().describe("Default 20"),
		start: z.number().int().min(1).optional(),
	}),
	annotations: READ_ONLY,
	handle: (ctx, args) => solutions(ctx, args),
});
