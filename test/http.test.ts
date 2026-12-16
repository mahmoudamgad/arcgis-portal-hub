/**
 * The Streamable HTTP server on plain Node: /health without a token, /mcp with one, a fresh server per request, and the
 * deployment's read-only switch reaching the HTTP surface. Real listener on 127.0.0.1, real requests.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedHostsFor, createHttpServer, httpConfigFromEnv, type HttpOptions } from "../src/local/http";
import { OPEN_POLICY, type ToolPolicy } from "../src/tools/policy";
import { props } from "./helpers";

const TOKEN = "test-token-0123456789abcdef";
const servers: Server[] = [];

async function serve(policy: ToolPolicy = OPEN_POLICY, extra: Partial<HttpOptions> = {}): Promise<string> {
	const options: HttpOptions = { token: TOKEN, policy, props: () => ({ props, ensureFresh: async () => {} }), ...extra };
	const server = createHttpServer(options);
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
	for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** The JSON-RPC answer from a Streamable HTTP response: JSON, or the last SSE event's data. */
async function rpc(url: string, body: unknown, token = TOKEN): Promise<any> {
	const response = await fetch(`${url}/mcp`, { method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream",
			...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify(body) });
	const text = await response.text();
	if ((response.headers.get("content-type") ?? "").includes("event-stream")) {
		const data = text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
		return data.length ? JSON.parse(data.at(-1)!) : null;
	}
	return text ? JSON.parse(text) : null;
}

describe("the HTTP server", () => {
	it("answers /health without a token and says whether the deployment is read-only", async () => {
		const url = await serve({ readOnly: true, allow: null });
		const response = await fetch(`${url}/health`);
		expect(response.status).toBe(200);
		const body: any = await response.json();
		expect(body).toMatchObject({ status: "ok", read_only: true });
		expect(body.tools).toBe(25); // the read surface, same as the list over stdio
		expect(JSON.stringify(body)).not.toContain("ACCESS-TOKEN"); // nothing about the signed-in user
	});

	it("refuses /mcp without a token or with the wrong one, and nothing runs", async () => {
		const url = await serve();
		const noToken = await fetch(`${url}/mcp`, { method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
		expect(noToken.status).toBe(401);
		expect(noToken.headers.get("www-authenticate")).toBe("Bearer");
		const wrong = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "not-the-token-not-the-token");
		expect(wrong).toMatchObject({ error: "unauthorized" }); // the 401 body is ours, not a JSON-RPC answer
	});

	it("serves MCP over HTTP: initialize, then tools/list, one fresh server per request", async () => {
		const url = await serve();
		const init = await rpc(url, { jsonrpc: "2.0", id: 1, method: "initialize",
			params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
		expect(init.result.serverInfo.name).toBeTruthy();
		const list = await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
		// no session was carried between the two requests: the second one works on its own
		expect(list.result.tools.length).toBeGreaterThan(20);
		expect(list.result.tools.map((t: any) => t.name)).toContain("portal_search");
	});

	it("the read-only switch reaches the HTTP surface too", async () => {
		const url = await serve({ readOnly: true, allow: null });
		await rpc(url, { jsonrpc: "2.0", id: 1, method: "initialize",
			params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
		const list = await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
		const names = list.result.tools.map((t: any) => t.name);
		expect(names).toContain("portal_item"); // reads of a mixed tool stay
		expect(names).not.toContain("portal_publish"); // a pure write does not
		const write = await rpc(url, { jsonrpc: "2.0", id: 3, method: "tools/call",
			params: { name: "portal_item", arguments: { item_id: "a".repeat(32), action: "delete" } } });
		const envelope = JSON.parse(write.result.content[0].text);
		expect(envelope).toMatchObject({ ok: false, code: "read_only" });
	});

	it("an unknown path is a 404, not a tool call", async () => {
		const url = await serve();
		const response = await fetch(`${url}/sse`, { method: "POST" });
		expect(response.status).toBe(404);
	});

	it("answers a body over the cap with 413 instead of buffering it", async () => {
		const url = await serve(OPEN_POLICY, { maxBodyBytes: 1024 });
		const response = await fetch(`${url}/mcp`, { method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(4000) } }) });
		expect(response.status).toBe(413);
	expect((await response.json() as any).error).toBe("payload_too_large");
	});

	it("answers 500 without the internal error text, and writes the detail to the operator's log", async () => {
		const written: string[] = [];
		const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => { written.push(String(chunk)); return true; });
		try {
			const url = await serve(OPEN_POLICY, { props: () => { throw new Error("SECRET-INTERNAL-DETAIL"); } });
			const response = await fetch(`${url}/mcp`, { method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
			expect(response.status).toBe(500);
			const text = await response.text();
			expect(text).not.toContain("SECRET-INTERNAL-DETAIL");
			expect(text).toContain("internal_error");
			expect(written.join("")).toContain("SECRET-INTERNAL-DETAIL");
		} finally {
			spy.mockRestore();
		}
	});

	it("accepts the bind address, loopback, this machine's name and MCP_HTTP_ALLOWED_HOSTS as Host headers", () => {
		const hosts = allowedHostsFor("0.0.0.0", 8787, ["gis.example.com:8787"], "build-box");
		expect(hosts).toContain("127.0.0.1:8787");
		expect(hosts).toContain("build-box:8787");
		expect(hosts).toContain("gis.example.com:8787");
		const cfg = httpConfigFromEnv({ MCP_HTTP_TOKEN: TOKEN, MCP_HTTP_HOST: "0.0.0.0", MCP_HTTP_PORT: "8787",
			MCP_HTTP_ALLOWED_HOSTS: "gis.example.com:8787" });
		expect(cfg.allowedHosts).toContain("gis.example.com:8787");
		expect(cfg.allowedHosts).toContain("0.0.0.0:8787");
		expect(cfg.maxBodyBytes).toBeGreaterThan(1024);
	});

	it("HTTP mode refuses to start without a real token", () => {
		expect(() => httpConfigFromEnv({})).toThrow(/MCP_HTTP_TOKEN is required/);
		expect(() => httpConfigFromEnv({ MCP_HTTP_TOKEN: "short" })).toThrow(/at least 16/);
		expect(() => httpConfigFromEnv({ MCP_HTTP_TOKEN: TOKEN, MCP_HTTP_PORT: "eighty" })).toThrow(/port number/);
		expect(() => httpConfigFromEnv({ MCP_HTTP_TOKEN: TOKEN, MCP_HTTP_MAX_BODY_BYTES: "10" })).toThrow(/MCP_HTTP_MAX_BODY_BYTES/);
		const loopback = httpConfigFromEnv({ MCP_HTTP_TOKEN: TOKEN });
		expect(loopback).toMatchObject({ host: "127.0.0.1", port: 8787, token: TOKEN });
		expect(loopback.allowedHosts).toContain("127.0.0.1:8787");
		expect(httpConfigFromEnv({ MCP_HTTP_TOKEN: TOKEN, MCP_HTTP_HOST: "0.0.0.0", MCP_HTTP_PORT: "9000" }))
			.toMatchObject({ host: "0.0.0.0", port: 9000, token: TOKEN });
	});
});
