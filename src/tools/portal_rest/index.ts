import { z } from "zod";
import { confirm, defineTool, DESTRUCTIVE } from "../shared/mcp";
import { rest } from "./handler";

export const tool = defineTool({
	name: "portal_rest",
	title: "Raw ArcGIS REST",
		description: "Raw ArcGIS REST call with the user's token, for anything the other tools do not cover. A GET is a read on most endpoints, but not all: a geoprocessing task's submitJob (or execute) starts a job, and admin endpoints change state through GET (start, stop, delete). Those GETs need confirm and are audited, and the answer says when a job was submitted. A POST to an operation that is not a read needs confirm. Prefer a specific tool when one exists.",
	schema: z.object({
		path: z.string(),
		method: z.enum(["GET", "POST"]).optional().describe("Default GET"),
		params: z.record(z.string(), z.unknown()).optional(),
		file: z.object({
			name: z.string().describe("File name, e.g. config.json"),
			content: z.unknown().optional().describe("The file's text; an object is sent as JSON"),
			base64: z.string().optional().describe("The file's bytes, base64: for a picture or any binary file (a logo as an "
				+ "Image item, an icon resource). Give this or content, not both"),
			type: z.string().optional().describe("Media type; default from the name"),
			field: z.string().optional().describe("Form field; default file"),
		}).optional().describe("POST only: a file sent as multipart"),
		max_chars: z.number().int().min(500).max(100000).optional(),
		confirm,
	}),
	annotations: DESTRUCTIVE,
	handle: (ctx, args) => rest(ctx, args),
});
