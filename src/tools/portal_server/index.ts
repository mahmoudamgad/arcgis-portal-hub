import { z } from "zod";
import { DESTRUCTIVE, defineTool } from "../shared/mcp";
import { serverAuth } from "../shared/server";
import { serverAdmin } from "./handler";

export const tool = defineTool({
	name: "portal_server",
	title: "ArcGIS Server: services and administration",
	description: "An ArcGIS Server's services: services | describe | status | start | stop | delete. The three changes "
		+ "confirm with a before/after preview and are audited. mode=portal (default) uses your portal sign-in for a "
		+ "federated server; mode=standalone uses server_token. See the Server administration page.",
	schema: z.object({
		action: z.enum(["services", "describe", "status", "start", "stop", "delete"]).optional().describe("Default services"),
		server: z.string().describe("Server root, e.g. https://gis.example.com/server"),
		service: z.string().optional().describe("Parcels/MapServer or Hosted/Parcels/MapServer"),
		folder: z.string().optional().describe("One folder for services"),
		mode: z.enum(["portal", "standalone"]).optional().describe("portal (default) or standalone"),
		server_token: z.string().optional().describe("standalone: the server's own token"),
		confirm: z.boolean().optional().describe("After the user approved the preview"),
	}),
	annotations: DESTRUCTIVE,
	// the actions that only read: a read-only deployment lists these and refuses the rest
	readActions: ["services", "describe", "status"],
	defaultAction: "services",
	handle: async (ctx, args) => serverAdmin(ctx, args, serverAuth(args.mode, args.server_token)),
});
