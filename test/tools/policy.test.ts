/**
 * What a deployment exposes: MCP_READ_ONLY and MCP_TOOLS are enforced at the list, at the call, and in the two tools
 * that can reach a write without being one (portal_rest, portal_batch). Every test here also proves what was NOT
 * sent: a refused call leaves the fake ArcGIS with no requests at all.
 */
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO } from "../../src/pages";
import { registerTools } from "../../src/tools";
import { assertExposed, exposedTools, isExposed, OPEN_POLICY, policyFromEnv, refuseHidden } from "../../src/tools/policy";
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
