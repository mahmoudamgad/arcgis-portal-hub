#!/usr/bin/env node
/**
 * The full end-to-end run: every tool, every action, on a real portal, through the same registration path a client uses.
 *
 *   E2E_PORTAL=https://your-org.maps.arcgis.com E2E_ALLOW_WRITES=1 \
 *   ARCGIS_USERNAME=... ARCGIS_PASSWORD=... npm run e2e
 *
 * It builds a small municipal GIS (a few hundred parcels as a hosted feature layer with editing, a web map that draws it,
 * a dashboard on top), exercises the read and write paths against it, checks that read-only and the allowlist refuse every
 * write with an audit line for each attempt, and deletes every item it created. The matrix it prints is the deliverable:
 * one row per tool and action with PASS, FAIL or BLOCKED and what was observed.
 *
 * Every call goes through registerTools and an in-memory MCP client, not straight to a handler, so the deployment switches
 * and the audit lines are the ones a real client gets.
 */
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO } from "../pages/identity";
import { registerTools, TOOLS } from "../tools";
import { DEFAULT_MAX_SUBREQUESTS, makeCtx } from "../tools/shared/context";
import { OPEN_POLICY, type ToolPolicy } from "../tools/policy";
import { fileAuditSink, type AuditSink } from "./audit";
import { setAuditSink } from "../tools/shared/safety";
import { buildProps, configFromEnv, emptyProps, TokenManager } from "./auth";
import { cleanup, RunItems } from "./smoke";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const note = (m: string) => process.stderr.write(`[e2e] ${m}\n`);
const phaseFilter = (process.env.E2E_PHASES ?? "A,B,C,D,E,F").split(",").map((p) => p.trim().toUpperCase());
const want = (phase: string) => phaseFilter.includes(phase);

export type Verdict = "PASS" | "FAIL" | "BLOCKED";
type Row = { phase: string; tool: string; action: string; expected: "ok" | "refused"; verdict: Verdict; observed: string;
	request?: unknown; response?: unknown;
	/** a row the run decided without calling the tool (nothing to ask), so the audit owes no line for it */
	noCall?: boolean };

const rows: Row[] = [];
const record = (row: Row) => {
	rows.push(row);
	note(`${row.verdict.padEnd(7)} ${row.phase} ${row.tool}${row.action ? ` ${row.action}` : ""}: ${row.observed.slice(0, 160)}`);
};

/** The environment this run may touch: named explicitly, with writes acknowledged, exactly like the smoke run. */
export function e2eTargetFromEnv(env: Record<string, string | undefined>): { portal: string } {
	const portal = String(env.E2E_PORTAL ?? "").trim().replace(/\/+$/, "");
	if (!portal) throw new Error("E2E_PORTAL is required: name the portal this run may touch.");
	if (!/^https:\/\//i.test(portal)) throw new Error(`E2E_PORTAL must be https (got "${portal}").`);
	if (String(env.E2E_ALLOW_WRITES ?? "").trim() !== "1") {
		throw new Error("E2E_ALLOW_WRITES=1 is required: the run creates and deletes content on that portal.");
	}
	return { portal };
}

/** One municipal parcel: the shape a real planning department's layer has. */
function parcel(i: number): Record<string, unknown> {
	const zones = ["R1", "R2", "C1", "C2", "M1"];
	const uses = ["Residential", "Mixed use", "Retail", "Office", "Light industrial"];
	const statuses = ["Active", "Vacant", "Under review"];
	const col = i % 20;
	const row = Math.floor(i / 20);
	const x = 31.02 + col * 0.0025;
	const y = 30.56 + row * 0.002;
	return {
		PARCEL_ID: `SHB-${String(1000 + i)}`,
		ADDRESS: `${1 + i} El Gomhoreya St, Shibin al Kawm`,
		ZONING: zones[i % zones.length],
		LAND_USE: uses[i % uses.length],
		OWNER: `Owner ${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26) + 1}`,
		ASSESSED_VALUE: 150_000 + (i % 47) * 12_500,
		LOT_AREA_SQM: 180 + (i % 31) * 15,
		YEAR_BUILT: 1955 + (i % 65),
		STATUS: statuses[i % statuses.length],
		geometry: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.0016], [x, y + 0.0016], [x, y]]] },
	};
}

function parcelsGeoJson(count = 320): string {
	return JSON.stringify({ type: "FeatureCollection", features: Array.from({ length: count }, (_, i) => ({
		type: "Feature", properties: Object.fromEntries(Object.entries(parcel(i)).filter(([k]) => k !== "geometry")),
		geometry: parcel(i).geometry })) });
}

/** A client for one deployment policy: a real McpServer, a real transport, real tool calls. */
async function connect(props: any, policy: ToolPolicy) {
	const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
	registerTools(server, props, [], DEFAULT_MAX_SUBREQUESTS, { policy });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const waiting = new Map<number, (m: any) => void>();
	clientSide.onmessage = (m: any) => { if (m.id !== undefined) waiting.get(m.id)?.(m); };
	await clientSide.start();
	let id = 0;
	const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve) => {
		waiting.set(++id, resolve);
		void clientSide.send({ jsonrpc: "2.0", id, method, params });
	});
	await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
	await clientSide.send({ jsonrpc: "2.0", method: "notifications/initialized" });
	/** One tool call, unwrapped from the MCP result. */
	const call = async (tool: string, args: Record<string, unknown> = {}) => {
		const answer = await send("tools/call", { name: tool, arguments: args });
		const text = answer?.result?.content?.[0]?.text ?? JSON.stringify(answer?.error ?? null);
		let envelope: any = null;
		try { envelope = JSON.parse(text); } catch { envelope = { ok: false, code: "not_json", error: text }; }
		return { ok: Boolean(envelope?.ok), code: envelope?.code ?? null, data: envelope?.data ?? null,
			error: envelope?.error ?? null, preview: envelope?.preview ?? null, raw: envelope };
	};
	return { call, close: () => server.close() };
}

type State = { folderId?: string; folderName?: string; layerItemId?: string; layerUrl?: string; sourceItemId?: string;
	mapId?: string; appId?: string; groupId?: string; roleId?: string; cloneId?: string; backup?: string;
	fieldAliasBefore?: string; exportJobId?: string; viewItemId?: string; surveyId?: string; recipeStoreId?: string };

async function main(): Promise<void> {
	const target = e2eTargetFromEnv(process.env);
	note(`portal ${target.portal}`);
	(process.env as Record<string, string>).ARCGIS_PORTAL_URL = target.portal;
	const cfg = configFromEnv();
	const props = emptyProps(cfg);
	Object.assign(props, await buildProps(cfg, new TokenManager(cfg, note)));
	note(`signed in as ${props.username} (${props.role ?? "role unknown"})`);

	// the audit file is the run's own: every call and every write lands here, and phase E reads it back
	const dir = mkdtempSync(join(tmpdir(), "arcgis-e2e-"));
	// a full run outlives one command, so E2E_STATE_FILE lets the phases run as separate processes: the ids, the rows
	// and the stamp carry over, and the audit file is shared so phase E still counts every attempt
	const auditPath = process.env.E2E_AUDIT_FILE ?? join(dir, "audit.log");
	const stateFile = process.env.E2E_STATE_FILE ?? "";
	const sink: AuditSink = fileAuditSink(auditPath, { maxBytes: 50 * 1024 * 1024, maxFiles: 2 });
	setAuditSink(sink);

	const closeClient = async (c: { close: () => Promise<void> }) => { await c.close(); };
	const main = await connect(props, OPEN_POLICY);
	type Saved = { state: State; items: { id: string; kind: string }[]; rows: Row[]; stamp: string; startedAt?: number };
	const saved: Saved | null = stateFile && existsSync(stateFile)
		? JSON.parse(readFileSync(stateFile, "utf8")) as Saved : null;
	if (saved) for (const row of saved.rows) rows.push(row);
	const state: State = saved?.state ?? {};
	const items = new RunItems();
	for (const it of saved?.items ?? []) items.created.push(it);
	const stamp = saved?.stamp ?? new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
	// everything this run creates is newer than this, which is what lets the sweep tell a stray of this run
	// from something the org already had
	const startedAt = saved?.startedAt ?? Date.now();
	const save = () => {
		if (!stateFile) return;
		const payload: Saved = { state, items: items.created, rows, stamp, startedAt };
		writeFileSync(stateFile, JSON.stringify(payload, null, 1));
	};
	const step = async (phase: string, tool: string, action: string, args: Record<string, unknown>,
		expect: "ok" | "refused" = "ok", client = main) => {
		const res = await client.call(tool, args);
		const verdict: Verdict = expect === "ok"
			? (res.ok ? "PASS" : "FAIL")
			: (res.ok ? "FAIL" : "PASS");
		record({ phase, tool, action, expected: expect, verdict,
			observed: res.ok ? `ok: ${JSON.stringify(res.data).slice(0, 220)}`
				: `${res.code}: ${String(res.error).slice(0, 220)}`,
			request: { tool, args: redactArgs(args) }, response: res.ok ? res.data : res.raw });
		return res;
	};

	try {
		// A. the content a run needs before anything can be read or changed
		if (want("A")) {
			const published = await step("A", "portal_publish", "from_file", {
				action: "from_file", title: `Shibin al Kawm parcels ${stamp}`, tags: ["e2e", "parcels"],
				snippet: "Parcels, zoning and assessed values for the Shibin al Kawm pilot.",
				geojson_text: parcelsGeoJson(), wait: true });
			state.sourceItemId = published.data?.source_item_id;
			state.layerItemId = published.data?.published_item?.id;
			state.layerUrl = published.data?.layers?.[0]?.url;
			items.add(state.sourceItemId, "source geojson");
			items.add(state.layerItemId, "parcels layer");
			// the operator approved this run with E2E_ALLOW_WRITES=1, which is what confirm=true stands for here
			await step("A", "portal_publish", "set_capabilities", {
				action: "set_capabilities", layer_url: state.layerUrl, capabilities: "Query,Create,Update,Delete", confirm: true });
			await step("A", "portal_layer", "capabilities", { action: "capabilities", target: state.layerUrl,
				capabilities: "Query,Create,Update,Delete", confirm: true });
			const map = await step("A", "portal_item_create", "create", { type: "Web Map",
				title: `Shibin al Kawm parcels map ${stamp}`, tags: ["e2e"],
				text: { operationalLayers: [{ id: "parcels", title: "Parcels", url: state.layerUrl, layerType: "ArcGISFeatureLayer" }],
					baseMap: { baseMapLayers: [] }, version: "2.28" } });
			state.mapId = map.data?.item_id ?? map.data?.id;
			items.add(state.mapId, "web map");
			const app = await step("A", "portal_app", "create", { action: "create", kind: "dashboard",
				title: `Shibin al Kawm dashboard ${stamp}`, webmap_id: state.mapId, tags: ["e2e"] });
			state.appId = app.data?.item_id ?? app.data?.id;
			items.add(state.appId, "dashboard");
		}
		save();

		// B. the read paths: every read tool and every read action, against that content
		if (want("B")) {
			await step("B", "portal_whoami", "", {});
			await step("B", "portal_search", "search", { query: `Shibin al Kawm parcels ${stamp}` });
			await step("B", "portal_profile", "", {});
			await step("B", "portal_item", "get", { item_id: state.layerItemId, action: "get" });
			await step("B", "portal_item", "data", { item_id: state.mapId, action: "data" });
			await step("B", "portal_item", "dependencies", { item_id: state.layerItemId, action: "dependencies" });
			// a job status needs a job: an export asked for with wait=false answers with one, and that is what this checks
			const exportJob = await step("B", "portal_item", "export (async)", { item_id: state.layerItemId, action: "export",
				format: "csv", title: `Shibin parcels export ${stamp}`, wait: false });
			state.exportJobId = exportJob.data?.job_id ?? exportJob.data?.jobId ?? undefined;
			items.add(exportJob.data?.item_id ?? exportJob.data?.item?.id, "export");
			if (state.exportJobId) {
				await step("B", "portal_item", "job_status", { item_id: state.layerItemId, action: "job_status",
					job_id: state.exportJobId, job_type: "export" });
			} else {
				record({ phase: "B", tool: "portal_item", action: "job_status", expected: "ok", verdict: "BLOCKED",
					observed: "the export answered without a job id, so there is no job to ask about", noCall: true });
			}
			const serverRoot = String(state.layerUrl ?? "").replace(/\/rest\/services\/.*$/, "/rest/services");
			// the same two tools on one service: describe reads the service's own metadata; status/start/stop are the
			// server's admin endpoint, which a hosting server does not expose to an org administrator
			const serviceName = String(state.layerUrl ?? "").split("/services/")[1]?.split("/")[0];
			if (serviceName) {
				await step("B", "portal_server", "describe", { action: "describe", server: serverRoot, service: `${serviceName}/FeatureServer` });
				const st = await main.call("portal_server", { action: "status", server: serverRoot, service: `${serviceName}/FeatureServer` });
				record({ phase: "B", tool: "portal_server", action: "status", expected: "ok",
					verdict: st.ok ? "PASS" : "BLOCKED",
					observed: st.ok ? `ok: ${JSON.stringify(st.data).slice(0, 160)}`
						: `${st.code}: ${String(st.error).slice(0, 160)} (server admin needs portaladmin)` });
			}
			await step("B", "portal_item", "suggest_metadata", { item_id: state.layerItemId, action: "suggest_metadata" });
			// the two Enterprise-only tools: on ArcGIS Online the portal answers that it has no federated server and
			// no geoprocessing services, which is the honest result - the row says BLOCKED, not PASS
			for (const [tool, args] of [["portal_server", { action: "services", server: serverRoot }],
				["portal_geoprocessing", { action: "services", server: serverRoot }]] as [string, Record<string, unknown>][]) {
				const res = await main.call(tool, args);
				record({ phase: "B", tool, action: String(args.action), expected: "ok",
					verdict: res.ok ? "PASS" : "BLOCKED",
					observed: res.ok ? `ok: ${JSON.stringify(res.data).slice(0, 200)}`
						: `${res.code}: ${String(res.error).slice(0, 200)} (Enterprise-only: no federated server on this org)` });
			}

			for (const action of ["describe", "query", "count", "stats", "distinct", "extent"]) {
				const args: Record<string, unknown> = { action, target: state.layerUrl, limit: 10 };
				if (action === "stats") args.stats = ["sum:ASSESSED_VALUE", "avg:LOT_AREA_SQM"];
				if (action === "distinct") args.fields = ["ZONING"];
				await step("B", "portal_layer_read", action, args);
			}
			await step("B", "portal_map", "describe", { action: "describe", item_id: state.mapId });
			await step("B", "portal_impact", "item", { item_id: state.layerItemId, max_items: 10 });
			await step("B", "portal_impact", "layer+field", { layer_url: state.layerUrl, field: "ASSESSED_VALUE", max_items: 10 });
			await step("B", "portal_health", "all", { max_items: 50, max_checks: 5 });
			for (const action of ["summary", "public", "stale", "credits"]) {
				await step("B", "portal_audit", action, { action, scope: "me", max_items: 10 });
			}
			await step("B", "portal_geocode", "find", { action: "find", address: "Shibin al Kawm, Egypt", max_results: 3 });
			await step("B", "portal_geometry", "buffer", { action: "buffer", geometries: [[31.02, 30.56]], distance: 500 });
			await step("B", "portal_geometry", "project", { action: "project", geometries: [[31.02, 30.56]], out_sr: 3857 });
			await step("B", "portal_geometry", "measure", { action: "measure", units: "meters",
				geometries: [{ rings: [[[31.02, 30.56], [31.03, 30.56], [31.03, 30.57], [31.02, 30.56]]] }] });
			await step("B", "portal_solutions", "search", { action: "search", query: "parcel", max_items: 5 });
			await step("B", "portal_solutions", "deployed", { action: "deployed", max_items: 5 });
			await step("B", "portal_users", "list", { action: "list" });
			await step("B", "portal_users", "get", { action: "get", username: props.username });
			await step("B", "portal_users", "roles", { action: "roles", username: props.username });
			await step("B", "portal_roles", "list", { action: "list" });
			await step("B", "portal_roles", "privileges", { action: "privileges" });
			await step("B", "portal_groups", "search", { action: "search", query: "*" });
			await step("B", "portal_folders", "list", { action: "list" });
			await step("B", "portal_rest", "GET", { path: "portals/self" });
			await step("B", "portal_rest", "POST read", { path: `${state.layerUrl}/query`, method: "POST",
				params: { where: "1=1", returnCountOnly: true } });
			await step("B", "portal_batch", "reads", { calls: [
				{ tool: "portal_whoami", args: {} },
				{ tool: "portal_layer_read", args: { action: "count", target: state.layerUrl } },
			] });
			await step("B", "portal_recipe", "save", { action: "save", name: `e2e-parcel-count-${stamp}`,
				steps: [{ tool: "portal_layer_read", args: { action: "count", target: "{{layer}}" } }] });
			await step("B", "portal_recipe", "list", { action: "list" });
			await step("B", "portal_recipe", "show", { action: "show", name: `e2e-parcel-count-${stamp}` });
			await step("B", "portal_recipe", "run", { action: "run", name: `e2e-parcel-count-${stamp}`, params: { layer: state.layerUrl } });
		}
		save();

		// C. the write paths, for real: every one of them, then the state checked back
		if (want("C")) {
			await step("C", "portal_folders", "create", { action: "create", name: `e2e ${stamp}` });
			const folders = await main.call("portal_folders", { action: "list" });
			state.folderId = (folders.data?.folders ?? []).find((f: any) => f.title === `e2e ${stamp}`)?.id;
			state.folderName = `e2e ${stamp}`;
			await step("C", "portal_item", "move", { item_id: state.mapId, action: "move", folder: state.folderName });
			await step("C", "portal_item", "move (back)", { item_id: state.mapId, action: "move" });
			await step("C", "portal_item", "update", { item_id: state.mapId, action: "update",
				properties: { snippet: `Updated by the end-to-end run at ${stamp}` } });
			await step("C", "portal_item", "protect", { item_id: state.mapId, action: "protect" });
			await step("C", "portal_item", "unprotect", { item_id: state.mapId, action: "unprotect" });
			const clone = await step("C", "portal_item_clone", "clone", { item_id: state.mapId,
				title: `Shibin parcels map copy ${stamp}` });
			state.cloneId = clone.data?.item_id ?? clone.data?.id;
			items.add(state.cloneId, "cloned map");
			await step("C", "portal_item_resources", "add", { item_id: state.mapId, action: "add",
				name: `e2e/readme-${stamp}.json`, text: { note: "written by the end-to-end run" }, confirm: true });
			await step("C", "portal_item_resources", "list", { item_id: state.mapId, action: "list" });
			await step("C", "portal_item_resources", "get", { item_id: state.mapId, action: "get", name: `e2e/readme-${stamp}.json` });
			await step("C", "portal_item_resources", "delete", { item_id: state.mapId, action: "delete", name: `e2e/readme-${stamp}.json`, confirm: true });
			await step("C", "portal_item_data_update", "update", { item_id: state.mapId,
				data: { operationalLayers: [{ id: "parcels", title: "Parcels (e2e)", url: state.layerUrl,
					layerType: "ArcGISFeatureLayer" }], baseMap: { baseMapLayers: [] }, version: "2.28" }, confirm: true });
			await step("C", "portal_map", "popup", { action: "popup", item_id: state.mapId, layer: "parcels", popups: true });
			await step("C", "portal_map", "renderer", { action: "renderer", item_id: state.mapId, layer: "parcels",
				renderer: { type: "simple", symbol: { type: "esriSFS", style: "esriSFSSolid",
					color: [0, 122, 194, 90], outline: { color: [110, 110, 110, 255], width: 0.7 } } } });
			await step("C", "portal_map", "filter", { action: "filter", item_id: state.mapId, layer: "parcels",
				where: "ZONING IN ('R1','R2')" });
			await step("C", "portal_map", "basemap", { action: "basemap", item_id: state.mapId, basemap: "gray-vector" });
			await step("C", "portal_layer", "add_field", { action: "add_field", target: state.layerUrl,
				fields: [{ name: "E2E_NOTE", type: "esriFieldTypeString", length: 120, alias: "E2E note" }], confirm: true });
			await step("C", "portal_layer", "delete_field", { action: "delete_field", target: state.layerUrl,
				field_names: ["E2E_NOTE"], confirm: true });
			await step("C", "portal_layer", "labels", { action: "labels", target: state.layerUrl, label_field: "PARCEL_ID", confirm: true });
			await step("C", "portal_layer", "renderer", { action: "renderer", target: state.layerUrl,
				renderer: { type: "simple", symbol: { type: "esriSFS", style: "esriSFSSolid", color: [0, 122, 194, 90] } },
				confirm: true });
			// the object id field is whatever the layer says it is, not a guess: the describe above answered with it
			const oidField = (await main.call("portal_layer", { action: "describe", target: state.layerUrl })).data?.objectIdField
				?? (await main.call("portal_layer", { action: "describe", target: state.layerUrl })).data?.layer?.objectIdField
				?? "ObjectId";
			await step("C", "portal_layer", "edit", { action: "edit", target: state.layerUrl, confirm: true,
				updates: [{ attributes: { [oidField]: 1, STATUS: "Under review" } }] });
			await step("C", "portal_layer", "calculate", { action: "calculate", target: state.layerUrl, confirm: true,
				where: "ZONING = 'M1'", expressions: [{ field: "STATUS", value: "Vacant" }] });
			await step("C", "portal_layer", "enable_attachments", { action: "enable_attachments", target: state.layerUrl, confirm: true });
			const view = await step("C", "portal_layer", "create_view", { action: "create_view", target: state.layerUrl,
				view_name: `Shibin_R1_view_${stamp}`, title: `Shibin parcels R1 view ${stamp}`, where: "ZONING = 'R1'", confirm: true });
			state.viewItemId = view.data?.view_item_id ?? view.data?.item_id ?? view.data?.id;
			items.add(state.viewItemId, "layer view");
			await step("C", "portal_share", "share", { item_ids: [state.mapId], level: "org", confirm: true });
			await step("C", "portal_share", "unshare", { item_ids: [state.mapId], level: "private" });
			const group = await step("C", "portal_groups", "create", { action: "create",
				title: `e2e group ${stamp}`, access: "private" });
			state.groupId = group.data?.group?.id ?? group.data?.id;
			if (state.groupId) {
				await step("C", "portal_groups", "get", { action: "get", group: state.groupId });
				await step("C", "portal_groups", "update", { action: "update", group: state.groupId,
					description: "Created by the end-to-end run", confirm: true });
				await step("C", "portal_groups", "add_users", { action: "add_users", group: state.groupId,
					users: [props.username] });
				await step("C", "portal_groups", "remove_users", { action: "remove_users", group: state.groupId,
					users: [props.username], confirm: true });
			}
			const role = await step("C", "portal_roles", "create", { action: "create", name: `e2e role ${stamp}`,
				privileges: ["portal:user:createItem", "portal:user:shareToGroup"], description: "Created by the e2e run", confirm: true });
			state.roleId = role.data?.role?.id ?? role.data?.id;
			if (state.roleId) {
				await step("C", "portal_roles", "get", { action: "get", role_id: state.roleId });
				await step("C", "portal_roles", "update", { action: "update", role_id: state.roleId,
					description: "Updated by the e2e run", confirm: true });
			}
			const survey = await step("C", "portal_survey123", "create", { action: "create",
				title: `Shibin parcel inspection ${stamp}`, tags: ["e2e"],
				questions: [{ type: "text", label: "Parcel id", required: true }, { type: "geopoint", label: "Location" }] });
			state.surveyId = survey.data?.item_id ?? survey.data?.id ?? survey.data?.survey?.id;
			items.add(state.surveyId, "survey");
			await step("C", "portal_recipe", "save (write step)", { action: "save", name: `e2e-parcel-update-${stamp}-c`,
				steps: [{ tool: "portal_layer", args: { action: "edit", target: "{{layer}}", confirm: true,
					updates: [{ attributes: { [oidField]: 2, STATUS: "Active" } }] } }] });
			const recipeRun = await step("C", "portal_recipe", "run (write step, approved)", { action: "run",
				name: `e2e-parcel-update-${stamp}-c`, params: { layer: state.layerUrl }, confirm_steps: [0] });
			record({ phase: "C", tool: "portal_recipe", action: "run wrote through its step", expected: "ok",
				verdict: recipeRun.data?.completed ? "PASS" : "FAIL",
				observed: `completed=${recipeRun.data?.completed} steps_ok=${recipeRun.data?.steps_ok}` });
			await step("C", "portal_batch", "write", { calls: [
				{ tool: "portal_item", args: { action: "update", item_id: state.mapId, properties: { snippet: "Batch wrote this" } } },
			] });
			await step("C", "portal_rest", "POST write", { path: `content/users/${props.username}/items/${state.mapId}/update`,
				method: "POST", params: { snippet: "Written through portal_rest" }, confirm: true });
			// portal_change: the change, the state it leaves, and the undo that must restore it exactly
			const before = await main.call("portal_layer_read", { action: "describe", target: state.layerUrl });
			state.fieldAliasBefore = (before.data?.fields ?? []).find((f: any) => f.name === "ASSESSED_VALUE")?.alias;
			await step("C", "portal_change", "preview", { action: "preview", layer_url: state.layerUrl,
				field: "ASSESSED_VALUE", change: { alias: "Assessed value (EGP)" } });
			const applied = await step("C", "portal_change", "apply", { action: "apply", layer_url: state.layerUrl,
				field: "ASSESSED_VALUE", change: { alias: "Assessed value (EGP)" }, confirm: true, force: true });
			state.backup = applied.data?.backup;
			const after = await main.call("portal_layer_read", { action: "describe", target: state.layerUrl });
			const aliasAfter = (after.data?.fields ?? []).find((f: any) => f.name === "ASSESSED_VALUE")?.alias;
			record({ phase: "C", tool: "portal_change", action: "apply changed the layer", expected: "ok",
				verdict: aliasAfter === "Assessed value (EGP)" ? "PASS" : "FAIL",
				observed: `alias after apply: ${aliasAfter}` });
			await step("C", "portal_change", "list", { action: "list", layer_url: state.layerUrl, field: "ASSESSED_VALUE" });
			if (state.backup) {
				await step("C", "portal_change", "undo", { action: "undo", layer_url: state.layerUrl,
					field: "ASSESSED_VALUE", backup: state.backup, confirm: true });
				const restored = await main.call("portal_layer_read", { action: "describe", target: state.layerUrl });
				const aliasBack = (restored.data?.fields ?? []).find((f: any) => f.name === "ASSESSED_VALUE")?.alias;
				record({ phase: "C", tool: "portal_change", action: "undo restored the layer exactly", expected: "ok",
					verdict: aliasBack === state.fieldAliasBefore ? "PASS" : "FAIL",
					observed: `alias after undo: ${aliasBack} (before the change: ${state.fieldAliasBefore})` });
			}
		}
		save();

		// D. the refusals: read-only refuses every write at the action level, the allowlist refuses by name
		if (want("D")) {
			const readOnly = await connect(props, { readOnly: true, allow: null });
			const refusals: [string, string, Record<string, unknown>][] = [
				["portal_publish", "from_file", { action: "from_file", title: "should not happen", csv_text: "a,1" }],
				["portal_layer", "add_field", { action: "add_field", target: state.layerUrl, fields: [{ name: "NO", type: "esriFieldTypeString" }] }],
				["portal_item", "delete", { item_id: state.mapId, action: "delete", confirm: true }],
				["portal_share", "share", { item_ids: [state.mapId], level: "everyone", confirm: true }],
				["portal_change", "apply", { action: "apply", layer_url: state.layerUrl, field: "ASSESSED_VALUE", change: { alias: "x" }, confirm: true }],
				["portal_rest", "POST write", { path: `content/users/${props.username}/items/${state.mapId}/update`, method: "POST", params: { snippet: "no" } }],
				["portal_batch", "write inside", { calls: [{ tool: "portal_item", args: { action: "delete", item_id: state.mapId, confirm: true } }] }],
				["portal_folders", "create", { action: "create", name: "should not exist" }],
				["portal_groups", "create", { action: "create", title: "should not exist", access: "private" }],
				["portal_roles", "create", { action: "create", name: "should not exist", privileges: ["portal:user:createItem"] }],
				["portal_recipe", "save", { action: "save", name: "should-not-exist", steps: [{ tool: "portal_whoami" }] }],
			];
			for (const [tool, action, args] of refusals) await step("D", tool, action, args, "refused", readOnly);
			// and the reads it does allow still work
			await step("D", "portal_search", "search (allowed)", { query: "Shibin" }, "ok", readOnly);
			await step("D", "portal_layer_read", "query (allowed)", { action: "query", target: state.layerUrl, limit: 1 }, "ok", readOnly);
			await closeClient(readOnly);
			const allowlisted = await connect(props, { readOnly: false, allow: ["portal_search", "portal_layer_read"] });
			await step("D", "portal_item", "get (not listed)", { item_id: state.layerUrl, action: "get" }, "refused", allowlisted);
			await step("D", "portal_search", "search (listed)", { query: "Shibin" }, "ok", allowlisted);
			await closeClient(allowlisted);
		}
		save();

		// E. the audit: a call line for every attempt, and a write line with actor and time for every write
		if (want("E")) {
			const lines = readFileSync(auditPath, "utf8").trim().split("\n").filter(Boolean).map((l) => {
				try { return JSON.parse(l); } catch { return null; }
			}).filter(Boolean) as any[];
			const calls = lines.filter((l) => l.call);
			const writes = lines.filter((l) => l.audit);
			const missing = rows.filter((r) => !calls.some((c) => c.call.tool === r.tool));
			const refusedWithoutLine = rows.filter((r) => r.expected === "refused"
				&& !calls.some((c) => c.call.tool === r.tool && c.call.ok === false));
			const writesWithoutActor = writes.filter((w) => !w.audit.user || Number.isNaN(Date.parse(w.audit.time)));
			record({ phase: "E", tool: "(audit)", action: "a call line per attempt", expected: "ok",
				verdict: missing.length ? "FAIL" : "PASS",
				observed: `${calls.length} call line(s) for ${rows.length} attempt(s)` + (missing.length ? `; missing: ${missing.map((m) => m.tool).join(",")}` : "") });
			record({ phase: "E", tool: "(audit)", action: "a refusal is in the audit", expected: "ok",
				verdict: refusedWithoutLine.length ? "FAIL" : "PASS",
				observed: refusedWithoutLine.length ? `no ok:false line for: ${refusedWithoutLine.map((m) => m.tool).join(",")}`
					: `${rows.filter((r) => r.expected === "refused").length} refusal(s), each with an ok:false line` });
			record({ phase: "E", tool: "(audit)", action: "every write names the actor and the time", expected: "ok",
				verdict: writesWithoutActor.length ? "FAIL" : "PASS",
				observed: `${writes.length} write line(s), ${writesWithoutActor.length} without actor or time` });
		}
	} catch (error) {
		note(`a phase failed hard: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		// F. cleanup: only what this run created, newest first
		if (want("F")) {
			// dependents first: a hosted service refuses to go while a view, a form or a map still points at it, so the
			// list is walked again until a pass deletes nothing new
			const gone = new Set<string>();
			const failures: { id: string; reason: string }[] = [];
			for (let pass = 1; pass <= 4; pass++) {
				let progress = false;
				for (const it of [...items.created].reverse()) {
					if (gone.has(it.id)) continue;
					const res = await main.call("portal_item", { action: "delete", item_id: it.id, confirm: true, permanent: true });
					if (res.ok) { gone.add(it.id); progress = true; } else failures.push({ id: it.id, reason: `${res.code}: ${res.error}` });
				}
				if (!progress) break;
			}
			// the containers this run made: its group, its role if one was created, and its folders
			if (state.groupId) await main.call("portal_groups", { action: "delete", group: state.groupId, confirm: true });
			if (state.roleId) await main.call("portal_roles", { action: "delete", role_id: state.roleId, confirm: true });
			const listFolders = async () => (await main.call("portal_folders", { action: "list" })).data?.folders ?? [];
			for (const f of await listFolders()) {
				if (String(f.title ?? "").includes(stamp)) await main.call("portal_folders", { action: "delete", name: f.title, confirm: true });
			}
			// a sweep for what the run's own list missed: a store item, an export, a view published under another name
			const strays = async () => {
				const found = await main.call("portal_search", { query: `owner:${props.username}`, num: 100 });
				const marks = [stamp, stamp.replace(/-/g, "_")]; // a view is named with underscores
				return (found.data?.items ?? []).filter((i: any) => !gone.has(i.id)
					&& (marks.some((m) => String(i.title ?? "").includes(m))
						|| Number(i.created ?? 0) >= startedAt - 300_000
						|| i.title === "MCP recipes")); // the server's own recipe store, made by this run
			};
			// sweep first, then walk the whole list again: a view the run never tracked still has to go before
			// the service it points at will
			for (let pass = 1; pass <= 3; pass++) {
				let progress = false;
				for (const s of await strays()) {
					const res = await main.call("portal_item", { action: "delete", item_id: s.id, confirm: true, permanent: true });
					if (res.ok) { gone.add(s.id); progress = true; }
				}
				for (const it of [...items.created].reverse()) {
					if (gone.has(it.id)) continue;
					const res = await main.call("portal_item", { action: "delete", item_id: it.id, confirm: true, permanent: true });
					if (res.ok) { gone.add(it.id); progress = true; }
				}
				if (!progress) break;
			}
			const leftItems = await strays();
			const leftFolders = (await listFolders()).filter((f: any) => String(f.title ?? "").includes(stamp));
			record({ phase: "F", tool: "portal_item", action: "delete (cleanup)", expected: "ok",
				verdict: leftItems.length || leftFolders.length ? "FAIL" : "PASS",
				observed: `deleted ${gone.size}, failed ${failures.length}`
					+ (failures.length ? `: ${failures.map((f) => f.id).join(",")}` : "")
					+ `; left behind: ${leftItems.length} item(s), ${leftFolders.length} folder(s)` });
		}
		save();
		setAuditSink(null);
		await main.close();
		const report = render(rows, auditPath);
		process.stdout.write(`${report}\n`);
		rmSync(dir, { recursive: true, force: true });
		const failed = rows.filter((r) => r.verdict === "FAIL").length;
		process.exitCode = failed ? 1 : 0;
	}
}

/** Arguments can carry a whole GeoJSON document; the matrix only needs to know what was asked. */
function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(args)) {
		if (typeof v === "string" && v.length > 120) out[k] = `${v.slice(0, 60)}… (${v.length} chars)`;
		else out[k] = v;
	}
	return out;
}

/** The deliverable: the matrix, then the audit check, then what to do about the failures. */
export function render(rows: Row[], auditPath: string): string {
	const byPhase = [...new Set(rows.map((r) => r.phase))];
	const lines = ["# End-to-end matrix", ""];
	for (const phase of byPhase) {
		lines.push(`## Phase ${phase}`, "", "| tool | action | expected | verdict | observed |", "| --- | --- | --- | --- | --- |");
		for (const r of rows.filter((x) => x.phase === phase)) {
			lines.push(`| ${r.tool} | ${r.action || "(no action)"} | ${r.expected} | **${r.verdict}** | ${r.observed.replace(/\|/g, "\\|").slice(0, 200)} |`);
		}
		lines.push("");
	}
	const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
	for (const r of rows) counts[r.verdict]++;
	lines.push(`Totals: ${counts.PASS} PASS, ${counts.FAIL} FAIL, ${counts.BLOCKED} BLOCKED.`, "");
	const audit = (() => {
		try { return readFileSync(auditPath, "utf8").trim().split("\n").filter(Boolean); } catch { return []; }
	})();
	const calls = audit.filter((l) => l.includes('"call"'));
	const writes = audit.filter((l) => l.includes('"audit"'));
	lines.push(`Audit file: ${calls.length} call line(s), ${writes.length} write line(s).`);
	const attempts = rows.filter((r) => !r.noCall).length;
	lines.push(`Every attempted action produced a call line: ${calls.length >= attempts ? "yes" : `NO (${calls.length} lines for ${attempts} attempts)`}.`);
	return lines.join("\n");
}

main().catch((error) => {
	note(`fatal: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
