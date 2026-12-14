/**
 * What a deployment exposes: MCP_READ_ONLY and MCP_TOOLS are enforced at the list, at the call, and in the two tools
 * that can reach a write without being one (portal_rest, portal_batch). Every test here also proves what was NOT
 * sent: a refused call leaves the fake ArcGIS with no requests at all.
 */
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO } from "../../src/pages";
import { registerTools } from "../../src/tools";
import { assertExposed, DUAL_USE, exposedTools, isExposed, isReadOnly, OPEN_POLICY, policyFromEnv, refuseHidden } from "../../src/tools/policy";
import { TOOLS } from "../../src/tools";
import { rest } from "../../src/tools/portal_rest/handler";
import { batch } from "../../src/tools/portal_batch/handler";
import { fakeCtx, ID, props, silence, USER } from "../helpers";

const READ_ONLY = { readOnly: true, allow: null };

/** A server with the tools this deployment exposes, and a client side that sends a request and waits for its reply. */
async function connect(policy = OPEN_POLICY) {
	const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
	registerTools(server, props, [], 50, { policy });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const waiting = new Map<number, (message: any) => void>();
	clientSide.onmessage = (message: any) => {
		if (message.id !== undefined && waiting.has(message.id)) waiting.get(message.id)!(message);
	};
	await clientSide.start();
	let id = 0;
	const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve) => {
		waiting.set(++id, resolve);
		void clientSide.send({ jsonrpc: "2.0", id, method, params });
	});
	await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
	await clientSide.send({ jsonrpc: "2.0", method: "notifications/initialized" });
	return { send, close: () => server.close() };
}

const names = (tools: any[]) => tools.map((t: any) => t.name).sort();

describe("the deployment switches", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("reads MCP_READ_ONLY and MCP_TOOLS from the environment", () => {
		expect(policyFromEnv({})).toEqual(OPEN_POLICY);
		for (const on of ["1", "true", "YES", " on "]) expect(policyFromEnv({ MCP_READ_ONLY: on }).readOnly).toBe(true);
		for (const off of ["0", "false", "", "no"]) expect(policyFromEnv({ MCP_READ_ONLY: off }).readOnly).toBe(false);
		expect(policyFromEnv({ MCP_TOOLS: " portal_search , portal_whoami ," })).toEqual({ readOnly: false, allow: ["portal_search", "portal_whoami"] });
		expect(policyFromEnv({ MCP_TOOLS: " , " }).allow).toBeNull(); // an empty list is not an allowlist of nothing
	});

	it("a read-only deployment lists only reads, and portal_rest advertises itself as one", async () => {
		const { send, close } = await connect(READ_ONLY);
		const { result } = await send("tools/list");
		const listed = result.tools;
		// every listed tool is a read: nothing that can change data is in the list at all
		expect(listed.every((t: any) => t.annotations.readOnlyHint === true)).toBe(true);
		expect(names(listed)).not.toContain("portal_publish");
		expect(names(listed)).not.toContain("portal_share");
		expect(names(listed)).not.toContain("portal_layer"); // the write half of the layer family
		expect(names(listed)).toContain("portal_layer_read");
		expect(names(listed)).toContain("portal_rest"); // its GETs are the escape hatch, its POSTs are refused
		expect(listed.find((t: any) => t.name === "portal_rest").annotations)
			.toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
		// and it is a strict subset: the full registry still holds the writes
		expect(listed.length).toBeLessThan(TOOLS.length);
		expect(listed.length).toBe(exposedTools(TOOLS, READ_ONLY).length);
		await close();
	});

	it("a mixed tool is still listed in read-only mode, says which actions run, and refuses a write action", async () => {
		silence();
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: ID, title: "t" })));
		vi.stubGlobal("fetch", fetchMock);
		const { send, close } = await connect(READ_ONLY);
		const { result } = await send("tools/list");
		const item = result.tools.find((t: any) => t.name === "portal_item");
		// a read-only deployment that cannot open an item is not read-only, it is broken: the tool is listed...
		expect(item).toBeTruthy();
		expect(item.annotations.readOnlyHint).toBe(true); // in this deployment it can only read
		// ...and it says which of its actions run, in the description and on the action field
		expect(item.description).toContain("get, data, dependencies, job_status, suggest_metadata");
		expect(item.description).toContain("MCP_READ_ONLY=1");
		expect(item.inputSchema.properties.action.description).toContain("only get, data, dependencies");
		// a write action is refused with the same code as a withheld tool, and nothing is sent
		const write = await send("tools/call", { name: "portal_item", arguments: { item_id: ID, action: "update",
			properties: { title: "x" } } });
		const refusal = JSON.parse(write.result.content[0].text);
		expect(refusal).toMatchObject({ ok: false, code: "read_only" });
		expect(refusal.error).toContain("portal_item action=update");
		// the read action of the same tool runs
		const read = await send("tools/call", { name: "portal_item", arguments: { item_id: ID, action: "get" } });
		expect(JSON.parse(read.result.content[0].text)).toMatchObject({ ok: true });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await close();
	});

	it("a read action that writes through a flag is refused when the flag is set", async () => {
		silence();
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, tags: [] })));
		vi.stubGlobal("fetch", fetchMock);
		const { send, close } = await connect(READ_ONLY);
		const write = await send("tools/call", { name: "portal_item", arguments: { item_id: ID, action: "suggest_metadata", apply: true } });
		expect(JSON.parse(write.result.content[0].text)).toMatchObject({ ok: false, code: "read_only" });
		expect(fetchMock).not.toHaveBeenCalled();
		await close();
	});

	it("a withheld tool cannot be called: the call is refused and nothing reaches ArcGIS", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true })));
		vi.stubGlobal("fetch", fetchMock);
		silence();
		const { send, close } = await connect(READ_ONLY);
		const answer = await send("tools/call", { name: "portal_publish", arguments: { action: "publish", item: { title: "x" } } });
		// an unknown tool name is refused by the server before any handler runs
		expect(answer.error ?? answer.result?.isError).toBeTruthy();
		expect(fetchMock).not.toHaveBeenCalled();
		await close();
	});

	it("the allowlist lists exactly its tools and refuses the rest by name", async () => {
		const policy = { readOnly: false, allow: ["portal_search", "portal_whoami"] };
		const { send, close } = await connect(policy);
		const { result } = await send("tools/list");
		expect(names(result.tools)).toEqual(["portal_search", "portal_whoami"]);
		await close();
		// the refusal names the allowlist, so the model can tell the operator what to change
		const refusal: any = (() => { try { refuseHidden("portal_publish", policy); } catch (e) { return e; } })();
		expect(refusal.code).toBe("tool_not_allowed");
		expect(refusal.message).toContain("portal_search, portal_whoami");
		// the same policy refuses inside a wrapper, which is the layer that runs even if a name leaks past the list
		expect(() => assertExposed(TOOLS.find((t) => t.name === "portal_publish")!, policy)).toThrow(/MCP_TOOLS/);
		expect(() => assertExposed(TOOLS.find((t) => t.name === "portal_search")!, policy)).not.toThrow();
	});

	it("every tool with an action switch is classified, so a new write action cannot slip through read-only", () => {
		const missing: string[] = [];
		for (const t of TOOLS) {
			const field: any = (t.schema.shape as any)?.action;
			if (!field) continue;
			const actions: string[] | undefined = (field.isOptional?.() ? field.unwrap() : field).options;
			if (!Array.isArray(actions)) continue;
			// a tool with an action switch is read-only, dual-use, or says which of its actions only read
			if (!(isReadOnly(t) || DUAL_USE.has(t.name) || t.readActions)) missing.push(t.name);
			// and every action it calls a read is one the tool actually has
			for (const a of t.readActions ?? []) expect(actions, `${t.name} readActions`).toContain(a);
		}
		expect(missing).toEqual([]);
	});

	it("read-only hides only the six tools that have no read action at all", async () => {
		const { send, close } = await connect(READ_ONLY);
		const { result } = await send("tools/list");
		const listed = names(result.tools);
		const hidden = TOOLS.map((t) => t.name).filter((n) => !listed.includes(n)).sort();
		expect(hidden).toEqual(["portal_item_clone", "portal_item_create", "portal_item_data_update", "portal_layer",
			"portal_publish", "portal_share"]);
		expect(listed).toContain("portal_batch"); // reads in one request still work
		expect(listed).toHaveLength(25);
		await close();
	});

	it("the read-only refusal says why, and a read is still exposed", () => {
		const refusal: any = (() => { try { refuseHidden("portal_publish", READ_ONLY); } catch (e) { return e; } })();
		expect(refusal.code).toBe("read_only");
		expect(refusal.message).toContain("MCP_READ_ONLY=1");
		expect(isExposed(TOOLS.find((t) => t.name === "portal_search")!, READ_ONLY)).toBe(true);
		expect(isExposed(TOOLS.find((t) => t.name === "portal_publish")!, READ_ONLY)).toBe(false);
	});

	it("portal_rest: a POST that writes is refused before any request, a POST read and every GET still work", async () => {
		silence();
		const { ctx, calls } = fakeCtx({
			"/portals/self": () => ({ id: "ORG" }),
			[`${USER}/items/${ID}/delete`]: () => ({ success: true }),
			"/FeatureServer/0/query": () => ({ features: [] }),
		}, props, READ_ONLY);
		// a write by POST: refused, and nothing was sent
		await expect(rest(ctx, { path: `content/users/jdoe_gis/items/${ID}/delete`, method: "POST" }))
			.rejects.toMatchObject({ code: "read_only" });
		// an admin GET that changes state: the admin API writes through GET, so read-only refuses it too
		await expect(rest(ctx, { path: "admin/services/pts.FeatureServer/stop" })).rejects.toMatchObject({ code: "read_only" });
		expect(calls).toHaveLength(0);
		// a read still works, both ways: a GET, and the POST a long query needs
		expect(await rest(ctx, { path: "portals/self" })).toMatchObject({ method: "GET", response: { id: "ORG" } });
		expect(await rest(ctx, { path: "https://services1.arcgis.com/ORG/arcgis/rest/services/pts/FeatureServer/0/query",
			method: "POST", params: { where: "1=1" } })).toMatchObject({ method: "POST" });
		expect(calls.map((c) => c.via)).toEqual(["get", "request"]);
	});

	it("portal_batch cannot reach a tool the deployment withholds, and stops before any call runs", async () => {
		silence();
		const { ctx, calls } = fakeCtx({}, props, READ_ONLY);
		const registry = new Map(TOOLS.map((t) => [t.name, t]));
		await expect(batch(ctx, { calls: [{ tool: "portal_publish", args: { action: "publish" } }] }, registry))
			.rejects.toMatchObject({ code: "read_only" });
		await expect(batch(ctx, { calls: [{ tool: "portal_search", args: { query: "x" } },
			{ tool: "portal_share", args: { action: "share" } }] }, registry)).rejects.toMatchObject({ code: "read_only" });
		expect(calls).toHaveLength(0); // the read in the second batch never ran either: the batch stops first
	});
});
