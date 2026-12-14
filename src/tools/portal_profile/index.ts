import { z } from "zod";
import { defineTool, READ_ONLY } from "../shared/mcp";
import { profileOf } from "./handler";

export const tool = defineTool({
	name: "portal_profile",
	title: "Portal profile",
	description: "What this portal is, read from the portal itself: the Enterprise release (rest/info), the Dashboards build "
		+ "and the chart schema its charts accept, the Experience Builder version, and which of those were read and which "
		+ "were estimated (with the reason). Read-only: nothing is created or changed.",
	schema: z.object({}),
	annotations: READ_ONLY,
	handle: (ctx) => profileOf(ctx),
});
