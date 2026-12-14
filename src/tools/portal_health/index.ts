import { z } from "zod";
import { defineTool, READ_ONLY } from "../shared/mcp";
import { health } from "./handler";

export const tool = defineTool({
	name: "portal_health",
	title: "Portal health report",
	description: "A report a manager can hand upward: public items that should not be (including publicly editable layers, "
		+ "checked against the service's own capabilities), items nobody opened in N days, broken items whose data source is "
		+ "gone, items that spend credits or storage, duplicates, and items whose owner left the org. Each area is scored, "
		+ "and the report carries a written summary. Read-only.",
	schema: z.object({
		stale_days: z.number().int().min(1).max(3650).optional().describe("Days without a view to count as stale; default 365"),
		max_items: z.number().int().min(1).max(2000).optional().describe("Items to scan; default 200"),
		max_checks: z.number().int().min(0).max(50).optional().describe("Per-item URL checks per area; default 10"),
		include: z.array(z.enum(["public", "stale", "broken", "credits", "duplicates", "owner_left"])).optional()
			.describe("Only these areas; default all"),
	}),
	annotations: READ_ONLY,
	handle: (ctx, args) => health(ctx, args),
});
