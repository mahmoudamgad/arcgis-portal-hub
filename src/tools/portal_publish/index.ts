import { z } from "zod";
import { confirm, defineTool, WRITES } from "../shared/mcp";
import { publish, setCapabilities } from "./handler";

export const tool = defineTool({
	name: "portal_publish",
	title: "Publish a hosted feature layer",
	description: "Publish data as a hosted feature layer. action=from_file: csv_text (latitude_field+longitude_field, or address_fields = geocoding credits, confirm) | geojson_text | item_id. action=from_url: a public https CSV/GeoJSON. action=overwrite: republish over the service named service_name. action=set_capabilities: change read/write rights (capabilities) of layer_url. Create from ONE source: csv_text (with latitude_field+longitude_field, or address_fields = geocoding credits, confirm), geojson_text, url (a public https CSV/GeoJSON), or item_id (an uploaded CSV / GeoJSON / Shapefile / File Geodatabase item). Up to 5 MB of text. Returns the published item and its layer URLs; wait=false returns at once with a job to check (portal_item action=job_status).",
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
			return setCapabilities(ctx, { layer_url: args.layer_url, capabilities: args.capabilities });
		}
		return publish(ctx, { ...args, title: args.title ?? "", overwrite: action === "overwrite" });
	},
});
