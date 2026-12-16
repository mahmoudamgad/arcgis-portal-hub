/**
 * The MCP tools. Each lives in its own folder: index.ts defines it (name, description, input schema, annotations,
 * handler) and handler.ts does the work; code several tools use is in shared/. Names, arguments and the
 * {"ok": ..., "data": ...} envelope match the portal tools this server follows.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import type { ArcGISProps } from "../arcgis";
import { tool as portalApp } from "./portal_app";
import { tool as portalAudit } from "./portal_audit";
import { tool as portalChange } from "./portal_change";
import { tool as portalHealth } from "./portal_health";
import { tool as portalImpact } from "./portal_impact";
import { batchTool } from "./portal_batch";
import { tool as portalFolders } from "./portal_folders";
import { tool as portalGeocode } from "./portal_geocode";
import { tool as portalGeoprocessing } from "./portal_gp";
import { tool as portalGeometry } from "./portal_geometry";
import { tool as portalGroups } from "./portal_groups";
import { tool as portalItem } from "./portal_item";
import { tool as portalItemClone } from "./portal_item_clone";
import { tool as portalItemCreate } from "./portal_item_create";
import { tool as portalItemDataUpdate } from "./portal_item_data_update";
import { tool as portalItemResources } from "./portal_item_resources";
import { readTool as portalLayerRead, writeTool as portalLayer } from "./portal_layer";
import { tool as portalMap } from "./portal_map";
import { tool as portalProfileTool } from "./portal_profile";
import { tool as portalPublish } from "./portal_publish";
import { recipeTool } from "./portal_recipe";
import { tool as portalRest } from "./portal_rest";
import { tool as portalRoles } from "./portal_roles";
import { tool as portalUsers } from "./portal_users";
import { tool as portalSearch } from "./portal_search";
import { tool as portalServer } from "./portal_server";
import { tool as portalShare } from "./portal_share";
import { tool as portalSolutions } from "./portal_solutions";
import { tool as portalSurvey123 } from "./portal_survey123";
import { tool as portalWhoami } from "./portal_whoami";
import { type Ctx, DEFAULT_MAX_SUBREQUESTS, makeCtx } from "./shared/context";
import { assertExposed, exposedTools, OPEN_POLICY, type ToolPolicy, visibleAnnotations, visibleTool } from "./policy";
import { envelope, toResult, type ToolSpec } from "./shared/mcp";
import { logCall } from "./shared/safety";

/** Everything portal_batch may call, in the order clients list them. */
const BATCHABLE = [portalWhoami, portalSearch, portalGeocode, portalGeometry, portalAudit, portalItem,
	portalImpact, portalChange, portalHealth, portalItemCreate, portalItemDataUpdate, portalItemResources, portalItemClone, portalFolders, portalShare,
	portalPublish, portalProfileTool, portalLayerRead, portalLayer, portalMap, portalApp, portalSolutions, portalSurvey123, portalGroups,
	portalRest, portalUsers, portalRoles, portalServer, portalGeoprocessing] as ToolSpec[];

const BY_NAME = new Map(BATCHABLE.map((t) => [t.name, t]));

export const TOOLS: ToolSpec[] = [...BATCHABLE, recipeTool(BY_NAME) as ToolSpec,
	batchTool(new Map(BATCHABLE.map((t) => [t.name, t]))) as ToolSpec];

/** The batch tool's registry for one deployment: a call to a withheld tool is not reachable, not merely refused. */
export function batchRegistry(policy: ToolPolicy): Map<string, ToolSpec> {
	return new Map(exposedTools(BATCHABLE, policy).map((t) => [t.name, t]));
}

/**
 * Progress for long jobs (publish, export): sent only when the client asked for it with a progressToken, and never
 * allowed to fail the call it reports on.
 */
function progressTo(extra: any): Ctx["progress"] {
	const token = extra?.mcpReq?._meta?.progressToken;
	const notify = extra?.mcpReq?.notify;
	if (token === undefined || token === null || typeof notify !== "function") return undefined;
	return (message, done = 0, total) => {
		void Promise.resolve()
			.then(() => notify({ method: "notifications/progress",
				params: { progressToken: token, progress: done, ...(total ? { total } : {}), message } }))
			.catch(() => undefined);
	};
}

export function registerTools(server: McpServer, props: ArcGISProps, extraHosts: string[] = [],
	maxSubrequests = DEFAULT_MAX_SUBREQUESTS,
	options: { structured?: boolean; auth?: () => Promise<void>; policy?: ToolPolicy } = {}): void {
	const policy = options.policy ?? OPEN_POLICY;
	for (const t of exposedTools(TOOLS, policy)) {
		const seen = visibleTool(t, policy); // read-only: the action list is narrowed to what this deployment runs
		server.registerTool(t.name, { title: t.title, description: seen.description, inputSchema: seen.schema,
			annotations: visibleAnnotations(t, policy) },
			async (args: any, extra: any) => {
				const ctx = makeCtx(props, extraHosts, maxSubrequests,
					{ progress: progressTo(extra), auth: options.auth, policy }); // a fresh budget per call
				const started = Date.now();
				// a call that arrives for a tool this deployment does not expose is refused before it reaches the handler
				const result = await envelope(ctx.props, () => (assertExposed(t, policy, args), t.handle(ctx, args)));
				logCall(props, { tool: t.name, action: typeof args?.action === "string" ? args.action : null, ok: result.ok,
					code: result.ok ? null : result.code, duration_ms: Date.now() - started, requests: ctx.budget?.used ?? 0 });
				return toResult(result, options.structured);
			});
	}
	auditLayerRejections(server, props);
}

/**
 * What a validation rejection may say in the log: which arguments were wrong, never what they held. The layer's message
 * reads "Invalid arguments for tool X: <path>: <what was wrong>", and the what-was-wrong half can name the value it
 * received, so only the paths are kept - and a part that is not a bare field path is dropped rather than guessed at.
 */
export function validationSummary(text: string): string {
	const after = text.replace(/^Input validation error:\s*/i, "")
		.replace(/^Invalid arguments for tool [^:]+:\s*/i, "");
	const fromArrays = [...after.matchAll(/"?path"?\s*:\s*\[([^\]]*)\]/gi)]
		.map((match) => match[1].replace(/["'\s]/g, ""));
	const fromParts = after.split(/[;,]/).map((part) => part.split(":")[0].trim())
		.filter((part) => /^[a-zA-Z0-9_.[\]]+$/.test(part));
	const unique = [...new Set([...fromArrays, ...fromParts].filter(Boolean))];
	return (unique.length ? `arguments do not match the schema at: ${unique.join(", ")}`
		: "arguments do not match the schema").slice(0, 300);
}

/**
 * A call the MCP layer itself refuses - a tool this deployment does not expose, or arguments that do not match its
 * schema - never reaches a tool handler, so nothing in the tool wrapper can record it. Without this hook such an
 * attempt leaves no trace at all, and the audit stops being the record of every attempt. The hook sits on the layer's
 * tools/call handler: it records the attempt (tool, action, actor, time, why) and rethrows, so the client still gets
 * the same error and tools/list is unchanged.
 */
export function auditLayerRejections(server: McpServer, props: ArcGISProps): void {
	const low: any = (server as any).server ?? (server as any)._server;
	const handlers: Map<string, any> | undefined = low?._requestHandlers;
	const previous = handlers?.get("tools/call");
	if (!handlers || typeof previous !== "function") return;
	handlers.set("tools/call", async (request: any, extra: any) => {
		const started = Date.now();
		try {
			const answer = await previous(request, extra);
			// an argument that does not match the schema does not throw: the layer answers with an isError result
			// whose text starts with "Input validation error", and the handler never ran
			const text = answer?.isError ? String(answer?.content?.[0]?.text ?? "") : "";
			if (text.startsWith("Input validation error")) {
				const args = request?.params?.arguments;
				logCall(props, {
					tool: String(request?.params?.name ?? "unknown"),
					action: typeof args?.action === "string" ? args.action : null,
					ok: false, code: "invalid_arguments", duration_ms: Date.now() - started, requests: 0,
					error: validationSummary(text),
				});
			}
			return answer;
		} catch (e: any) {
			const args = request?.params?.arguments;
			logCall(props, {
				tool: String(request?.params?.name ?? "unknown"),
				action: typeof args?.action === "string" ? args.action : null,
				ok: false, code: "mcp_rejected", duration_ms: Date.now() - started, requests: 0,
				error: String(e?.message ?? e).slice(0, 300),
			});
			throw e;
		}
	});
}
