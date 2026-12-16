import { z } from "zod";
import { DESTRUCTIVE, defineTool } from "../shared/mcp";
import { serverAuth } from "../shared/server";
import { geoprocessing } from "./handler";

export const tool = defineTool({
	name: "portal_geoprocessing",
	title: "ArcGIS Server: geoprocessing",
	description: "Geoprocessing: services | describe | task | submit (confirms first, answers with the job id) | status "
		+ "| result. Same server, mode and host rules as portal_server. See the Geoprocessing page.",
	schema: z.object({
		action: z.enum(["services", "describe", "task", "submit", "status", "result"]).optional().describe("Default services"),
		server: z.string().describe("Server root, e.g. https://gis.example.com/server"),
		service: z.string().optional().describe("Utilities/PrintingTools/GPServer"),
		task: z.string().optional().describe("The task name, e.g. Export Web Map"),
		params: z.record(z.string(), z.unknown()).optional().describe("Submit: the task parameters by name"),
		job_id: z.string().optional().describe("The id submit answered with"),
		folder: z.string().optional().describe("One folder for services"),
		mode: z.enum(["portal", "standalone"]).optional().describe("portal (default) or standalone"),
		server_token: z.string().optional().describe("standalone: the server's own token"),
		confirm: z.boolean().optional().describe("After the user approved the preview"),
	}),
	annotations: DESTRUCTIVE,
	// the actions that only read: a read-only deployment lists these and refuses the rest
	readActions: ["services", "describe", "task", "status", "result"],
	defaultAction: "services",
	handle: async (ctx, args) => geoprocessing(ctx, args, serverAuth(args.mode, args.server_token)),
});
