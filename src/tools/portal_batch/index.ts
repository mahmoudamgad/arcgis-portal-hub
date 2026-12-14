import { z } from "zod";
import { defineTool, DESTRUCTIVE, type ToolSpec } from "../shared/mcp";
import { batch, MAX_CALLS } from "./handler";

/** portal_batch runs the other tools, so it is built from their definitions. */
export function batchTool(tools: Map<string, ToolSpec>) {
	return defineTool({
		name: "portal_batch",
		title: "Run several tools at once",
			description: "Run several portal_* calls in one request, in order, with {{callN.path}} placeholders for earlier results. Use it when a workflow needs dependent calls; each call is gated as if called alone.",
	schema: z.object({
			calls: z.array(z.object({
				tool: z.string().describe("A portal_* tool name"),
				args: z.record(z.string(), z.unknown()).optional().describe("That tool's arguments; may contain {{callN.path}}"),
			})).min(1).max(MAX_CALLS),
			stop_on_error: z.boolean().optional().describe("Default true"),
			parallel: z.boolean().optional().describe("Independent calls only; default false"),
		}),
		annotations: DESTRUCTIVE,
		handle: (ctx, args) => batch(ctx, args, tools),
	});
}
