import { z } from "zod";
import { defineTool, DESTRUCTIVE } from "../shared/mcp";
import { change } from "./handler";

export const tool = defineTool({
	name: "portal_change",
	title: "Change a layer field safely",
	description: "Change one field of a hosted layer (alias, visible, editable, delete) with the impact report first: a "
		+ "reference that would break stops the call unless force=true. The field definition is saved on the service item "
		+ "before the change, and action=undo restores it. A delete is not reversible: it removes the field and every value "
		+ "in it, and undo only re-creates the field, empty.",
	schema: z.object({
		action: z.enum(["preview", "apply", "undo", "list"]).optional().describe("Default preview"),
		layer_url: z.string().describe("The layer: …/FeatureServer/0 (hosted, with an item)"),
		field: z.string().describe("The field name"),
		change: z.object({
			alias: z.string().optional(),
			visible: z.boolean().optional(),
			editable: z.boolean().optional(),
			delete: z.boolean().optional().describe("Remove the field and every value in it (destructive). The backup holds "
				+ "the definition only: undo re-creates the field empty, and the values are gone"),
		}).optional().describe("What to change; with action=apply, at least one key"),
		force: z.boolean().optional().describe("Apply even though other items would break"),
		backup: z.string().optional().describe("undo: the backup-layer-*.json name apply answered with"),
		confirm: z.boolean().optional().describe("After the user approved the preview"),
	}),
	annotations: DESTRUCTIVE,
	readActions: ["preview", "list"],
	defaultAction: "preview",
	handle: (ctx, args) => change(ctx, args),
});
