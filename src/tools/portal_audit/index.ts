import { z } from "zod";
import { defineTool, READ_ONLY } from "../shared/mcp";
import { contentAudit } from "./handler";

export const tool = defineTool({
	name: "portal_audit",
	title: "Audit content",
		description: "Read-only review of content: summary (items per sharing level), public (what everyone sees, and which public layers anyone can edit), stale (not modified in N days), credits (org credits and storage). Changes nothing.",
	schema: z.object({
		action: z.enum(["summary", "public", "stale", "credits"]).optional().describe("Default summary"),
		scope: z.enum(["me", "org"]).optional().describe("Default me"),
		days: z.number().int().min(1).optional().describe("stale: not modified for this many days; default 365"),
		max_items: z.number().int().min(1).max(50).optional().describe("public / stale: items listed; default 25"),
	}),
	annotations: READ_ONLY,
	handle: (ctx, args) => contentAudit(ctx, args),
});
