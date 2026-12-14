import { z } from "zod";
import { defineTool, READ_ONLY } from "../shared/mcp";
import { impact } from "./handler";

export const tool = defineTool({
	name: "portal_impact",
	title: "What breaks if this changes",
	description: "Before you change or delete something: everything that references this item, layer or field, with the JSON "
		+ "path or dependency record that proves each link and a severity (will_break / will_degrade / informational), plus "
		+ "a summary a person can read. Give item_id, or layer_url (…/FeatureServer/0) with an optional field name.",
	schema: z.object({
		item_id: z.string().optional().describe("The item to measure (32-character id)"),
		layer_url: z.string().optional().describe("A layer to measure: …/FeatureServer or …/FeatureServer/0"),
		field: z.string().optional().describe("A field name: report what reads it (popups, renderers, filters, expressions)"),
		max_items: z.number().int().min(1).max(100).optional().describe("Dependent items to scan; default 25"),
	}),
	annotations: READ_ONLY,
	handle: (ctx, args) => impact(ctx, args),
});
