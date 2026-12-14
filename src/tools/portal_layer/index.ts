import { z } from "zod";
import { DESTRUCTIVE, defineTool, layer, target } from "../shared/mcp";
import { LAYER_ACTIONS, layer as dispatch } from "./handler";

/**
 * One tool for the whole layer family. It replaces portal_layer_query, portal_layer_schema, portal_layer_edit and
 * portal_arcade: same actions, same arguments, same confirm previews, and four tools' worth of context saved.
 */
export const tool = defineTool({
	name: "portal_layer",
	title: "Layers: read, shape, edit, Arcade",
	description: "A feature layer or table, in one tool. Reads: describe | query | count | stats | distinct | extent | "
		+ "attachments | related. Shape it: add_field | delete_field | capabilities | renderer | labels | create_view | "
		+ "enable_attachments. Edit its data: edit | calculate | truncate | append | add_attachment | delete_attachments. "
		+ "Arcade: arcade_templates | arcade_check | arcade_popup | arcade_label | arcade_form. target is the layer (item id "
		+ "or .../FeatureServer[/N] URL); a numeric layer is a layer id first, and a position only when no id matches, which "
		+ "the result says. Writes confirm with a before/after preview and are audited.",
	schema: z.object({
		action: z.enum(LAYER_ACTIONS as [string, ...string[]]).optional()
			.describe("Default query. Reads: describe|query|count|stats|distinct|extent|attachments|related. Shape: add_field|delete_field|capabilities|renderer|labels|create_view|enable_attachments. Data: edit|calculate|truncate|append|add_attachment|delete_attachments. Arcade: arcade_templates|arcade_check|arcade_popup|arcade_label|arcade_form"),
		target: target.optional().describe("The layer: item id or .../FeatureServer[/N] URL (arcade_check: the layer to check against)"),
		layer: z.union([z.number().int().min(0), z.string()]).optional().describe("Layer id in the service, or its name; default 0"),
		// reads
		where: z.string().optional().describe("SQL where; default 1=1 (calculate: the rows to change)"),
		fields: z.array(z.union([z.string(), z.object({ name: z.string(), type: z.string().optional(),
			length: z.number().int().optional(), alias: z.string().optional(), nullable: z.boolean().optional() })]))
			.optional().describe("Reads: field names to return. add_field: the fields to create"),
		limit: z.number().int().min(1).max(1000).optional().describe("Default 50 (distinct: 200)"),
		format: z.enum(["rows", "geojson"]).optional().describe("query: rows (default) or a GeoJSON FeatureCollection in WGS84"),
		max_chars: z.number().int().min(1000).max(200000).optional().describe("Size cap of the rows returned; default 40000"),
		offset: z.number().int().min(0).optional(),
		order_by: z.string().optional().describe("e.g. POP DESC"),
		return_geometry: z.boolean().optional(),
		stats: z.array(z.union([z.string(), z.record(z.string(), z.unknown())])).optional().describe('"sum:POP" or raw outStatistics'),
		group_by: z.string().optional().describe("Field(s) to group stats by"),
		object_ids: z.array(z.number().int()).optional().describe("attachments / related: the features"),
		relationship_id: z.union([z.number().int(), z.string()]).optional().describe("related: id or name"),
		geometry: z.union([z.array(z.number()).min(2).max(4), z.record(z.string(), z.unknown())]).optional()
			.describe("Spatial filter: [x, y], [xmin, ymin, xmax, ymax] or Esri geometry JSON"),
		geometry_sr: z.number().int().optional().describe("WKID of geometry; default 4326"),
		spatial_rel: z.enum(["intersects", "contains", "within", "crosses", "touches", "overlaps", "envelope_intersects"])
			.optional().describe("Default intersects"),
		distance: z.number().positive().optional().describe("Features within this distance of geometry"),
		units: z.enum(["meters", "kilometers", "feet", "miles"]).optional().describe("For distance; default meters"),
		out_sr: z.number().int().optional().describe("WKID for returned geometry"),
		// schema
		field_names: z.array(z.string()).optional().describe("delete_field: the fields to remove"),
		capabilities: z.string().optional().describe("capabilities: e.g. Query,Create,Update,Delete"),
		renderer: z.record(z.string(), z.any()).optional().describe("renderer: a style built from the data"),
		label_field: z.string().optional(),
		label_expression: z.string().optional(),
		view_name: z.string().optional().describe("create_view: the new view's name"),
		view_where: z.string().optional(),
		view_fields: z.array(z.string()).optional(),
		// edit
		adds: z.array(z.unknown()).optional(),
		updates: z.array(z.unknown()).optional(),
		deletes: z.array(z.union([z.number(), z.string()])).optional().describe("Object ids to delete"),
		expressions: z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())]).optional(),
		use_global_ids: z.boolean().optional(),
		rollback_on_failure: z.boolean().optional(),
		batch_size: z.number().int().min(1).max(2000).optional().describe("Default 500"),
		dry_run: z.boolean().optional().describe("edit / calculate / append: show what would change"),
		object_id: z.number().int().optional().describe("add_attachment: the feature"),
		file_name: z.string().optional(),
		content_base64: z.string().optional().describe("The file, base64 (data: URLs accepted)"),
		content_text: z.string().optional().describe("Or the file as plain text"),
		content_type: z.string().optional().describe("e.g. image/jpeg, application/pdf"),
		attachment_ids: z.array(z.number().int()).optional(),
		source_item_id: z.string().optional().describe("append: the uploaded file item whose rows are added"),
		upsert: z.boolean().optional().describe("append: update rows that already exist"),
		match_field: z.string().optional().describe("append with upsert: the unique field to match on"),
		update_geometry: z.boolean().optional(),
		wait: z.boolean().optional().describe("append: default true, wait for the job"),
		// arcade
		context: z.enum(["popup", "label", "form", "style", "dashboard", "field_calculation"]).optional()
			.describe("arcade: where the expression runs"),
		expression: z.string().max(20000).optional().describe("arcade: the expression"),
		values: z.record(z.string(), z.string()).optional().describe("arcade_templates: placeholder values"),
		webmap_id: z.string().optional().describe("arcade_popup / arcade_label: the web map"),
		title: z.string().optional(),
		field: z.string().optional().describe("arcade_form: the field the expression is for"),
		role: z.enum(["calculation", "constraint", "visibility", "editable"]).optional().describe("arcade_form: the field role"),
		return_type: z.enum(["string", "number", "boolean", "date"]).optional(),
		confirm: z.boolean().optional().describe("After the user approved the preview"),
	}),
	annotations: DESTRUCTIVE,
	handle: async (ctx, args) => dispatch(ctx, args as any),
});

export { layer };
