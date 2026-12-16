/**
 * portal_rest: raw ArcGIS REST with the signed-in user's token, for anything the other tools do not cover.
 * GET sends the token in a header and reads on most endpoints, but a GET is not always a read: a geoprocessing
 * task's submitJob (and execute) starts a job over GET, and the admin endpoints change state through GET too
 * (start, stop, delete, refresh, unregister). Both are confirmed and audited like any other write: an admin GET
 * needs confirm unless its operation is on the read allowlist, and a GET that submits work always does. POST needs
 * confirm=true
 * unless the operation is read-only (query, search, generateRenderer, ...). The token only goes to the portal and
 * its service hosts (hostAllowed). A POST can carry a file (multipart), e.g. an item resource: ArcGIS sanitizes a
 * resource sent as `text` like HTML, a file it keeps as is. A GET of something that is not JSON (a resource file)
 * returns its text.
 */
import { ArcGISError, sharingUrl } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { truncate } from "../shared/format";
import { audit, requireConfirm } from "../shared/safety";

export const READ_ONLY_POST = new Set(["query", "search", "generaterenderer", "queryrelatedrecords", "queryattachments",
	"querydomains", "querytopfeatures", "identify", "find", "validatesql", "querybins", "queryanalytic", "info", "self",
	"estimate", "querydatastatistics"]);

/**
 * The admin operations a GET may still run without confirm. Everything else on an admin path is confirmed: the
 * admin API changes state through GET (start, stop, delete, refresh, unregister, upgrade, edit...), and a tool that
 * treated every GET as a read would stop a live service while the user believed nothing had changed.
 */
export const READ_ONLY_GET = new Set(["info", "self", "status", "list", "services", "machines", "data", "statistics",
	"logs", "query", "count", "reports", "usage", "licenses", "properties", "settings", "types", "permissions",
	"versions", "manifest", "healthcheck", "system", "index", "clusters", "servers"]);

/**
 * The GET operations that submit work instead of reading it. Esri's REST reference lists GET among the methods of
 * a geoprocessing task's submitJob, and execute runs the task; either one starts work that can edit data, spend
 * credits and take minutes, so a GET is not a read here. The admin GETs that change state are the other case, and
 * isAdminPath/READ_ONLY_GET above decide those.
 */
export const SUBMITS_WORK_GET = new Set(["submitjob", "execute"]);

/** True for a geoprocessing task: a path with a GPServer segment. The operation name alone says nothing - a GET to
 *  content/items/<id>/resources/execute reads an item resource that happens to be called "execute", and
 *  content/groups/execute reads a group - so a job is only submitted when the path really is a GP task. */
export function isGpTask(url: string): boolean {
	return /(^|\/)gpserver(\/|$)/i.test(new URL(url).pathname);
}

/** True for a path that reaches an admin endpoint: /rest/admin/..., /rest/services/.../admin, /portaladmin/... */
export function isAdminPath(url: string): boolean {
	return /(^|\/)(portaladmin|admin)(\/|$)/i.test(new URL(url).pathname);
}

export function restUrl(portal: string, path: string): string {
	return /^https?:\/\//i.test(path) ? path : `${sharingUrl(portal)}/${path.replace(/^\/+/, "")}`;
}

export function operationOf(url: string): string {
	return new URL(url).pathname.replace(/\/+$/, "").split("/").pop()!.toLowerCase();
}

export type RestFile = { name: string; content?: unknown; base64?: string; type?: string; field?: string };

export async function rest(ctx: Ctx, args: { path: string; method?: "GET" | "POST"; params?: Record<string, unknown>;
	file?: RestFile; confirm?: boolean; max_chars?: number }) {
	const method = (args.method ?? "GET").toUpperCase();
	if (method !== "GET" && method !== "POST") throw new ArcGISError("method must be GET or POST.", "bad_argument");
	if (!args.path) throw new ArcGISError("path is required (e.g. portals/self, or a .../FeatureServer/0 URL).", "bad_argument");
	const url = restUrl(ctx.props.portal, args.path);
	const op = operationOf(url);
	// a GET that submits work: only a geoprocessing task's submitJob/execute, never an item resource or a group
	// that carries the same word in its name
	const submits = method === "GET" && SUBMITS_WORK_GET.has(op) && isGpTask(url);
	// This tool is the one that can write without being a write tool, so read-only mode is enforced here too, by the
	// same read allowlists the confirm rail uses: a POST to a read operation (a long query) still works, every other
	// POST is refused, and so is an admin GET that changes state. Refused before any request, host lookup included.
	if (ctx.policy?.readOnly) {
		const writes = method === "GET" ? submits || (isAdminPath(url) && !READ_ONLY_GET.has(op)) : !READ_ONLY_POST.has(op);
		if (writes) {
			throw new ArcGISError(`portal_rest ${method} to ${op} is refused: this deployment runs read-only `
				+ "(MCP_READ_ONLY=1) and that call can change data. Nothing was sent. Reads still work, and the operator "
				+ "can lift the switch.", "read_only");
		}
	}
	// the portal, its owning system, its federated servers, and any host the portal named as one of its services
	await ctx.ensureAllowed(url);
	const params = { ...(args.params ?? {}) };
	const limit = Math.max(500, Math.min(Math.trunc(args.max_chars ?? 20000), 100000));
	const file = args.file && fileOf(args.file);
	if (file && method !== "POST") throw new ArcGISError("A file is sent with method POST.", "bad_argument");
	let res: unknown;
	if (method === "GET") {
		const admin = isAdminPath(url);
		if (admin && !READ_ONLY_GET.has(op)) {
			requireConfirm(args.confirm, `GET ${op} on an admin endpoint (it can change the service)`, { url, params },
				"The admin API changes state through GET too: start, stop, delete and refresh are GETs.");
		} else if (submits) {
			requireConfirm(args.confirm, `GET ${op} on ${new URL(url).pathname} (it submits work, and the job can change data)`,
				{ url, params },
				"A geoprocessing task's submitJob (and execute) starts work over GET: it is a write, not a read.");
		}
		try {
			res = await (ctx.get ?? ctx.request)(url, params);
		} catch (e) {
			if (!(e instanceof ArcGISError) || e.code !== "not_json" || e.body === undefined) throw e;
			return { url, method, chars: e.body.length, next: null, raw: true, response: truncate(e.body, limit) };
		}
		if (admin && !READ_ONLY_GET.has(op)) {
			audit(ctx.props, { tool: "portal_rest", action: "admin_get", target: url, ok: true });
		} else if (submits) {
			const job = res as any;
			audit(ctx.props, { tool: "portal_rest", action: "submit_job", target: url, ok: true,
				details: { operation: op, ...(job && typeof job === "object" && job.jobId ? { job_id: job.jobId } : {}) } });
		}
	} else {
		if (!READ_ONLY_POST.has(op)) {
			const sending = file ? { file: { name: file.name, type: file.type, bytes: file.content.length } } : {};
			requireConfirm(args.confirm, `POST to ${op}`, { url, params, ...sending });
		}
		const upload = ctx.upload;
		if (file && !upload) throw new ArcGISError("Files cannot be sent from here.", "bad_argument");
		res = file && upload ? await upload(url, params, file) : await ctx.request(url, params);
		if (!READ_ONLY_POST.has(op)) audit(ctx.props, { tool: "portal_rest", action: "post", target: url, ok: true });
	}
	const text = JSON.stringify(res ?? null);
	const body: any = res;
	const next = body && typeof body === "object" && body.nextStart > 0 ? { start: body.nextStart }
		: body?.exceededTransferLimit ? { resultOffset: Number(params.resultOffset ?? 0) + (body.features?.length ?? 0) } : null;
	const answer: Record<string, unknown> = { url, method, chars: text.length, next,
		response: text.length <= limit ? res : truncate(text, limit) };
	// A GET that submits work is not a read: the answer says so, next to the job the server handed back. A plain
	// read keeps exactly the shape it had, so nothing changes for the calls that only read.
	if (submits) {
		answer.submitted = true;
		if (body && typeof body === "object") {
			if (body.jobId) answer.job_id = body.jobId;
			if (body.jobStatus) answer.job_status = body.jobStatus;
		}
	}
	return answer;
}

/** The file to send: text as is, anything else as JSON; the type follows the name unless given. */
const IMAGE_TYPES: [RegExp, string][] = [[/\.png$/i, "image/png"], [/\.jpe?g$/i, "image/jpeg"], [/\.gif$/i, "image/gif"],
	[/\.svg$/i, "image/svg+xml"], [/\.webp$/i, "image/webp"], [/\.ico$/i, "image/x-icon"], [/\.pdf$/i, "application/pdf"]];

/** The file to send: its text, or its bytes when base64 was given (a picture cannot go up as text: it is mangled). */
function fileOf(f: RestFile) {
	if (!f.name || /[\\/]/.test(f.name)) throw new ArcGISError("file.name is a file name such as config.json.", "bad_argument");
	const both = f.base64 !== undefined && f.content !== undefined && f.content !== null;
	if (both) throw new ArcGISError("file: give content (text) or base64 (bytes), not both.", "bad_argument");
	if (f.base64 === undefined && (f.content === undefined || f.content === null)) {
		throw new ArcGISError("file.content (text) or file.base64 (bytes) is required.", "bad_argument");
	}
	const bytes = f.base64 === undefined ? null : Buffer.from(String(f.base64).replace(/^data:[^;]+;base64,/, ""), "base64");
	if (bytes && !bytes.length) throw new ArcGISError("file.base64 is not base64.", "bad_argument");
	const content = bytes ?? (typeof f.content === "string" ? f.content : JSON.stringify(f.content));
	const type = f.type ?? (bytes ? IMAGE_TYPES.find(([re]) => re.test(f.name))?.[1] ?? "application/octet-stream"
		: /\.json$/i.test(f.name) ? "application/json"
			: /\.(html?|xml|csv|txt)$/i.test(f.name) ? "text/plain" : "application/octet-stream");
	return { name: f.name, content, type, ...(f.field ? { field: f.field } : {}) };
}
