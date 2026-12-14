import { z } from "zod";
import { defineTool, WRITES } from "../shared/mcp";
import { QUESTION_TYPES } from "./draft";
import { survey123 } from "./handler";

export const tool = defineTool({
	name: "portal_survey123",
	title: "Survey123",
		description: "Build a Survey123 survey: create, publish, or convert an XLSForm, and read a survey's info. Use it when the user wants a survey or form rather than a plain feature layer.",
	schema: z.object({
		action: z.enum(["create", "publish", "xlsform", "info"]).optional().describe("Default create"),
		title: z.string().optional(),
		summary: z.string().optional(),
		questions: z.array(z.object({
			type: z.enum(QUESTION_TYPES),
			label: z.string(),
			choices: z.array(z.union([z.string(), z.object({ value: z.string(), label: z.string(), filter: z.string().optional() })])).optional(),
			required: z.boolean().optional(),
			hint: z.string().max(500).optional(),
			name: z.string().max(31).optional().describe("publish/xlsform: the name used as ${name} in expressions"),
			group: z.string().max(100).optional().describe("publish/xlsform: questions in a row with one group form a group"),
			relevant: z.string().optional().describe("publish/xlsform: show when, e.g. ${status} = 'damaged'"),
			constraint: z.string().optional().describe("publish/xlsform: valid when, e.g. . >= 0"),
			constraint_message: z.string().optional(),
			calculation: z.string().optional(),
			default: z.string().optional(),
			appearance: z.string().optional(),
			read_only: z.boolean().optional(),
			required_message: z.string().optional(),
			choice_filter: z.string().optional().describe("publish/xlsform: e.g. filter=${region}"),
		})).max(100).optional(),
		pages: z.boolean().optional().describe("publish/xlsform: each group on its own page"),
		target: z.string().optional().describe("A feature layer item id whose fields become the questions"),
		layer: z.union([z.string(), z.number()]).optional().describe("Layer of target (index or name)"),
		survey_id: z.string().optional().describe("info: the survey's Form item id"),
		folder: z.string().optional(),
		tags: z.array(z.string()).optional(),
	}),
	annotations: WRITES,
	// the actions that only read: a read-only deployment lists these and refuses the rest
	readActions: ["info"],
	defaultAction: "create",
	handle: (ctx, args) => survey123(ctx, args as any),
});
