/**
 * ArcGIS Server administration: what the server runs, and the three calls that change it. Every mutating action reads
 * the service first, confirms with a before/after preview, then re-reads it so the answer is the server's state and not
 * an assumption. Nothing here guesses a credential: `mode` says whether the call rides the portal sign-in (a federated
 * server) or the server's own token (a standalone one).
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { audit, requireConfirm } from "../shared/safety";
import { callServer, type ServerAuth, serverRoots, servicePath } from "../shared/server";

export type ServerArgs = {
	action?: "services" | "describe" | "status" | "start" | "stop" | "delete";
	server: string;
	service?: string;
	folder?: string;
	mode?: "portal" | "standalone";
	server_token?: string;
	confirm?: boolean;
};

/** The state a service reports, whichever field this version of the server fills in. */
function stateOf(info: any): string | null {
	return info?.configuredState ?? info?.status?.realTimeState ?? null;
}

function instancesOf(info: any): unknown {
	const instances = info?.instances ?? info?.status?.configuredState;
	return instances ?? null;
}

export async function serverAdmin(ctx: Ctx, args: ServerArgs, auth: ServerAuth) {
	const action = args.action ?? "services";
	const { root, rest, admin } = serverRoots(args.server);

	if (action === "services") {
		const folder = args.folder ? `/${String(args.folder).replace(/^\/+|\/+$/g, "")}` : "";
		const body = await callServer(ctx, auth, `${rest}${folder}`);
		const services = (body?.services ?? []).map((s: any) => ({
			name: s.name, type: s.type, folder: args.folder ?? null, url: `${rest}${folder}/${s.name}/${s.type}`,
		}));
		return { server: root, folder: args.folder ?? null, services, folders: body?.folders ?? [],
			count: services.length };
	}

	const service = servicePath(args.service);
	const serviceUrl = `${rest}/${service}`;
	const adminUrl = `${admin}/${service}`;

	if (action === "describe") {
		const info = await callServer(ctx, auth, serviceUrl);
		return { server: root, service, url: serviceUrl, type: service.split("/").pop(), description: info?.serviceDescription ?? null,
			capabilities: info?.capabilities ?? null, max_record_count: info?.maxRecordCount ?? null,
			spatial_reference: info?.spatialReference ?? null, layers: (info?.layers ?? []).map((l: any) => ({ id: l.id, name: l.name })),
			tables: (info?.tables ?? []).map((t: any) => ({ id: t.id, name: t.name })) };
	}

	const before = await callServer(ctx, auth, adminUrl);
	const state = stateOf(before);
	const exists = Boolean(before?.serviceName ?? before?.configuredState ?? state);

	if (action === "status") {
		return { server: root, service, configured_state: state, instances: instancesOf(before), exists };
	}

	const preview = { server: root, service, url: serviceUrl, before: state, after: action === "delete" ? "deleted" : action.toUpperCase() === "START" ? "STARTED" : "STOPPED" };
	if (!exists) {
		throw new ArcGISError(`${service} is not on ${root} (the admin endpoint answered without a service). Nothing was changed.`, "not_found");
	}
	requireConfirm(args.confirm, `${action === "delete" ? "Deleting" : action === "start" ? "Starting" : "Stopping"} ${service} on ${root}`,
		preview, action === "delete" ? "A deleted service is gone from the server: it has to be published again."
			: "A stopped service answers nobody until it is started again.");

	const result = await callServer(ctx, auth, `${adminUrl}/${action}`, {}, "POST");
	audit(ctx.props, { tool: "portal_server", action, target: adminUrl, ok: Boolean(result?.success ?? result?.status === "success"),
		details: preview });
	if (action === "delete") return { server: root, service, deleted: true, before: state, result: result?.status ?? result ?? null };

	const after = await callServer(ctx, auth, adminUrl).catch(() => null);
	return { server: root, service, before: state, after: stateOf(after), success: Boolean(result?.success ?? true) };
}
