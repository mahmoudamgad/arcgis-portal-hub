/**
 * Geoprocessing: what a server's GP services offer, and running a task. Submitting a job is a write - it costs server
 * time and can write data - so it confirms first and answers with the job id; the caller then polls status and reads
 * the results. Nothing here invents a credential: the same `mode` as portal_server decides whose token goes.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { audit, requireConfirm } from "../shared/safety";
import { callServer, type ServerAuth, serverRoots, servicePath } from "../shared/server";

export type GpArgs = {
	action?: "services" | "describe" | "task" | "submit" | "status" | "result";
	server: string;
	service?: string;
	task?: string;
	params?: Record<string, unknown>;
	job_id?: string;
	folder?: string;
	mode?: "portal" | "standalone";
	server_token?: string;
	confirm?: boolean;
};

/** `folder/name/GPServer` -> the same, checked; a GP task path is `service/taskName`. */
function gpService(service: string | undefined): string {
	const path = servicePath(service);
	if (!/GPServer$/.test(path)) {
		throw new ArcGISError(`'${path}' is not a geoprocessing service: the path ends with GPServer, e.g. Utilities/PrintingTools/GPServer.`,
			"bad_argument");
	}
	return path;
}

function taskPath(task: string | undefined): string {
	const name = String(task ?? "").trim();
	if (!name) throw new ArcGISError("task is required: the task name inside the GP service, e.g. Export Web Map.", "bad_argument");
	if (/[\/\\]|\.\.|[?#]/.test(name)) throw new ArcGISError("task is a task name, not a path.", "bad_argument");
	return encodeURIComponent(name);
}

function jobPath(jobId: string | undefined): string {
	const id = String(jobId ?? "").trim();
	if (!id) throw new ArcGISError("job_id is required: the id submit answered with.", "bad_argument");
	if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new ArcGISError("job_id is the id the job was given, e.g. j8f2c1a9d4b.", "bad_argument");
	return id;
}

export async function geoprocessing(ctx: Ctx, args: GpArgs, auth: ServerAuth) {
	const action = args.action ?? "services";
	const { root, rest } = serverRoots(args.server);

	if (action === "services") {
		const folder = args.folder ? `/${String(args.folder).replace(/^\/+|\/+$/g, "")}` : "";
		const body = await callServer(ctx, auth, `${rest}${folder}`);
		const services = (body?.services ?? []).filter((s: any) => s.type === "GPServer").map((s: any) => ({
			name: s.name, folder: args.folder ?? null, url: `${rest}${folder}/${s.name}/GPServer` }));
		return { server: root, folder: args.folder ?? null, services, count: services.length, folders: body?.folders ?? [] };
	}

	const service = gpService(args.service);
	const serviceUrl = `${rest}/${service}`;

	if (action === "describe") {
		const info = await callServer(ctx, auth, serviceUrl);
		const tasks = (info?.tasks ?? []).map((t: string) => ({ name: t, url: `${serviceUrl}/${encodeURIComponent(t)}` }));
		return { server: root, service, url: serviceUrl, description: info?.serviceDescription ?? null,
			execution_type: info?.executionType ?? null, tasks, count: tasks.length };
	}

	if (action === "task") {
		const info = await callServer(ctx, auth, `${serviceUrl}/${taskPath(args.task)}`);
		return { service, task: args.task, display_name: info?.displayName ?? null, description: info?.description ?? null,
			execution_type: info?.executionType ?? null, parameters: (info?.parameters ?? []).map((p: any) => ({
				name: p.name, display_name: p.displayName ?? null, direction: p.direction ?? null, data_type: p.dataType ?? null,
				required: Boolean(p.parameterType === "esriGPParameterTypeRequired") })) };
	}

	if (action === "submit") {
		const task = taskPath(args.task);
		const params = args.params ?? {};
		// a job costs server time and can write data: the preview is the whole call, so the user approves exactly it
		requireConfirm(args.confirm, `Submitting the geoprocessing job ${args.task} on ${service}`, { server: root, service,
			task: args.task, params }, "The job runs on the server and can write data; it is not undone by cancelling the call.");
		const res = await callServer(ctx, auth, `${serviceUrl}/${task}/submitJob`, params, "POST");
		const jobId = res?.jobId ?? res?.jobID ?? null;
		audit(ctx.props, { tool: "portal_geoprocessing", action: "submit", target: `${serviceUrl}/${task}`, ok: Boolean(jobId),
			details: { job_id: jobId } });
		if (!jobId) {
			throw new ArcGISError(`The server accepted the submit but named no job id: ${JSON.stringify(res).slice(0, 300)}`, "no_job_id");
		}
		return { service, task: args.task, job_id: jobId, status: res?.jobStatus ?? res?.status ?? "submitted",
			next: `portal_geoprocessing action=status job_id=${jobId}, then action=result` };
	}

	if (action === "status") {
		const id = jobPath(args.job_id);
		const job = await callServer(ctx, auth, `${serviceUrl}/jobs/${id}`);
		return { service, job_id: id, status: job?.jobStatus ?? job?.status ?? null,
			messages: (job?.messages ?? []).map((m: any) => `${m.type ?? ""} ${m.description ?? ""}`.trim()).filter(Boolean),
			results: Object.keys(job?.results ?? {}) };
	}

	const id = jobPath(args.job_id);
	const job = await callServer(ctx, auth, `${serviceUrl}/jobs/${id}`);
	const names = Object.keys(job?.results ?? {});
	if (!names.length) {
		return { service, job_id: id, status: job?.jobStatus ?? job?.status ?? null, results: null,
			note: "the job lists no results yet: poll action=status until it says esriJobSucceeded" };
	}
	const results: Record<string, unknown> = {};
	for (const name of names) {
		// each result is its own resource: a printed map is a URL, a feature set is JSON
		const value = await callServer(ctx, auth, `${serviceUrl}/jobs/${id}/results/${encodeURIComponent(name)}`).catch((e) => ({
			error: e instanceof Error ? e.message : String(e) }));
		// a value is the answer; a paramUrl on its own is a file to fetch (a printed map, a zipped shapefile)
		results[name] = (value as any)?.value !== undefined ? (value as any).value
			: (value as any)?.paramUrl ? { url: `${serviceUrl}/jobs/${id}/results/${encodeURIComponent(name)}` } : value;
	}
	return { service, job_id: id, status: job?.jobStatus ?? job?.status ?? null, results };
}
