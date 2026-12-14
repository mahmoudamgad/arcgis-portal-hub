import { z } from "zod";
import { confirm, defineTool, WRITES } from "../shared/mcp";
import { publish, setCapabilities } from "./handler";

export const tool = defineTool({
	name: "portal_publish",
	title: "Publish a hosted feature layer",
		description: "Publish a CSV, GeoJSON, file or URL as a hosted layer, overwrite an existing one, or set its capabilities. Use portal_layer_edit to change features afterwards.",
	schema: z.object({
		action: z.enum(["from_file", "from_url", "overwrite", "set_capabilities"]).optional()
			.describe("Default from_file; from_url publishes a public https CSV/GeoJSON; overwrite replaces the service "
				+ "of service_name; set_capabilities changes read/write rights on layer_url"),
		title: z.string().optional().describe("Required for from_file/from_url/overwrite"),
		csv_text: z.string().optional(),
		geojson_text: z.string().optional(),
		url: z.string().optional(),
		item_id: z.string().optional(),
		folder: z.string().optional().describe("Created if missing; omit for root"),
		tags: z.array(z.string()).optional(),
		snippet: z.string().optional(),
		latitude_field: z.string().optional(),
		longitude_field: z.string().optional(),
		address_fields: z.record(z.string(), z.string()).optional().describe('e.g. {"Address":"ADDR","City":"CITY"}'),
		wait: z.boolean().optional().describe("Default true: wait for the publish job (up to a minute)"),
		service_name: z.string().optional().describe("For overwrite: the existing service name (default from the title)"),
		layer_url: z.string().optional().describe("For set_capabilities: e.g. https://host/server/rest/services/X/FeatureServer/0"),
		capabilities: z.string().optional().describe("For set_capabilities: e.g. 'Query,Create,Update,Delete'"),
		confirm,
	}),
	annotations: WRITES,
	// every action here writes: a read-only deployment does not list this tool at all
	readActions: [],
	handle: (ctx, args) => {
		const action = args.action ?? "from_file";
		if (action === "set_capabilities") {
			if (!args.layer_url || !args.capabilities) throw new Error("layer_url and capabilities are required");
			// confirm travels with the call: without it the preview is the only thing this action can ever return
			return setCapabilities(ctx, { layer_url: args.layer_url, capabilities: args.capabilities, confirm: args.confirm });
		}
		return publish(ctx, { ...args, title: args.title ?? "", overwrite: action === "overwrite" });
	},
});
