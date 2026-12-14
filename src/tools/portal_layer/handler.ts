/**
 * The layer family as one tool: reading a layer, shaping its schema, editing its data and writing Arcade into the apps
 * that show it. The four handlers behind it are unchanged - this only picks the right one, so every safety behaviour
 * they carry (confirm previews, layer resolution by id, spatial-reference checks, audit) stays exactly as it was.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { arcade } from "../portal_arcade/handler";
import { edit } from "../portal_layer_edit/handler";
import { layerQuery } from "../portal_layer_query/handler";
import { schema } from "../portal_layer_schema/handler";

export const QUERY_ACTIONS = new Set(["describe", "query", "count", "stats", "distinct", "extent", "attachments", "related"]);
export const SCHEMA_ACTIONS = new Set(["add_field", "delete_field", "capabilities", "renderer", "labels", "create_view",
	"enable_attachments"]);
export const EDIT_ACTIONS = new Set(["edit", "calculate", "truncate", "append", "add_attachment", "delete_attachments"]);
export const ARCADE_ACTIONS = new Set(["arcade_templates", "arcade_check", "arcade_popup", "arcade_label", "arcade_form"]);

export type LayerAction = "describe" | "query" | "count" | "stats" | "distinct" | "extent" | "attachments" | "related"
	| "add_field" | "delete_field" | "capabilities" | "renderer" | "labels" | "create_view" | "enable_attachments"
	| "edit" | "calculate" | "truncate" | "append" | "add_attachment" | "delete_attachments"
	| "arcade_templates" | "arcade_check" | "arcade_popup" | "arcade_label" | "arcade_form";

export const READ_ACTIONS: LayerAction[] = ["describe", "query", "count", "stats", "distinct", "extent", "attachments", "related"];
export const WRITE_ACTIONS: LayerAction[] = ["add_field", "delete_field", "capabilities", "renderer", "labels", "create_view",
	"enable_attachments", "edit", "calculate", "truncate", "append", "add_attachment", "delete_attachments",
	"arcade_templates", "arcade_check", "arcade_popup", "arcade_label", "arcade_form"];

export const LAYER_ACTIONS: LayerAction[] = ["describe", "query", "count", "stats", "distinct", "extent", "attachments",
	"related", "add_field", "delete_field", "capabilities", "renderer", "labels", "create_view", "enable_attachments",
	"edit", "calculate", "truncate", "append", "add_attachment", "delete_attachments", "arcade_templates", "arcade_check",
	"arcade_popup", "arcade_label", "arcade_form"];

export type LayerArgs = Record<string, unknown> & { action?: LayerAction; target?: string };

/**
 * The one argument that means two things: a read names fields as strings, add_field describes them as objects. Each
 * family gets what it expects, and the mismatch is refused by name rather than reaching a handler as a surprise.
 */
export function normalizeFields(action: LayerAction, fields: unknown): unknown {
	if (!Array.isArray(fields)) return fields;
	const objects = fields.filter((f) => f && typeof f === "object");
	const strings = fields.filter((f) => typeof f === "string");
	if (SCHEMA_ACTIONS.has(action)) {
		return fields.map((f) => (typeof f === "string" ? { name: f } : f));
	}
	if (objects.length && QUERY_ACTIONS.has(action)) {
		throw new ArcGISError(`${action} takes fields as names (["POP", "NAME"]); a field object is for add_field.`, "bad_argument");
	}
	return strings.length === fields.length ? fields : fields;
}

export async function layer(ctx: Ctx, args: LayerArgs) {
	const action = (args.action ?? "query") as LayerAction;
	const family = QUERY_ACTIONS.has(action) ? "query" : SCHEMA_ACTIONS.has(action) ? "schema"
		: EDIT_ACTIONS.has(action) ? "edit" : ARCADE_ACTIONS.has(action) ? "arcade" : null;
	if (!family) {
		throw new ArcGISError(`action must be one of ${LAYER_ACTIONS.join(", ")}.`, "bad_argument");
	}
	const fields = normalizeFields(action, args.fields);
	const common = { ...args, fields };
	if (family === "arcade") {
		// the tool's own prefix keeps the two namespaces apart; the handler knows the bare action
		return arcade(ctx, { ...common, action: action.replace(/^arcade_/, "") } as any);
	}
	if (!args.target) {
		throw new ArcGISError(`${action} needs target: a layer item id, or a .../FeatureServer[/N] URL.`, "bad_argument");
	}
	if (family === "query") return layerQuery(ctx, common as any);
	if (family === "schema") return schema(ctx, { ...common, action } as any);
	return edit(ctx, { ...common, action } as any);
}
