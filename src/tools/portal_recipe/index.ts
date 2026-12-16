import { z } from "zod";
import { defineTool, WRITES, type ToolSpec } from "../shared/mcp";
import { recipe } from "./handler";

/** portal_recipe runs other tools, so it is built from their definitions, like portal_batch. */
export function recipeTool(tools: Map<string, ToolSpec>) {
	return defineTool({
		name: "portal_recipe",
		title: "Repeatable recipes",
			description: "Save a named sequence of tool calls with {{placeholders}}, list and show what is saved, and run one with params. Every step is gated as if called directly, and a step that needs confirmation stops the run until you approve it.",
	schema: z.object({
			action: z.enum(["list", "show", "save", "run"]).optional().describe("Default list"),
			name: z.string().optional().describe("save/show/run: the recipe name"),
			description: z.string().optional().describe("save: what the recipe is for"),
			steps: z.array(z.object({
				tool: z.string().describe("A portal_* tool name"),
				args: z.record(z.string(), z.unknown()).optional().describe("Its arguments; may contain {{placeholder}}"),
				label: z.string().optional().describe("What this step is for, shown in the report"),
			})).optional().describe("save: the steps, in order"),
			params: z.record(z.string(), z.unknown()).optional().describe("run: values for the placeholders"),
			confirm_steps: z.array(z.number().int().min(0)).optional().describe("run: steps the user approved"),
			from: z.number().int().min(0).optional().describe("run: the step to start from (0-based); the steps before it "
				+ "do not run again. Omit it to run from the start: after a run stopped, pass the from in its resume hint, or "
				+ "from=0 to run the whole recipe again"),
			max_steps: z.number().int().min(1).max(50).optional().describe("run: stop after this many steps"),
		}),
		annotations: WRITES,
		readActions: ["list", "show"],
		defaultAction: "list",
		handle: (ctx, args) => recipe(ctx, args, tools),
	});
}
