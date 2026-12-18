/**
 * The demo on Cloudflare Workers: the same six read tools over the same sample dataset, served as a Worker's fetch.
 *
 * A Worker has no listening socket and no disk, so this is not the Node server wrapped up: it is the same tool surface
 * (`./tools`) answering a Request. What stays true is the part that matters: the demo cannot reach ArcGIS, because every
 * ArcGIS request goes to the dataset (`installDemoData`) and every other host is refused.
 */
import { McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { MCP_SERVER_INFO, VERSION } from "../pages/identity";
import { registerPrompts } from "../prompts";
import { registerTools } from "../tools";
import { demoPage } from "./page";
import { DEMO_POLICY, DEMO_PROPS, DEMO_TOOLS, installDemoData, invokeDemoTool } from "./tools";

const LIMIT_PER_MINUTE = 120;
const hits = new Map<string, { count: number; reset: number }>();

/** 120 requests a minute per address: enough for a person trying it, not enough to be a load test. */
function allowed(address: string): boolean {
	const now = Date.now();
	const entry = hits.get(address);
	if (!entry || entry.reset < now) {
		hits.set(address, { count: 1, reset: now + 60_000 });
		return true;
	}
	entry.count++;
	return entry.count <= LIMIT_PER_MINUTE;
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8",
		"cache-control": "no-store" } });
}

const DEMO_INSTRUCTIONS = "This is the read-only demo of ArcGIS Web MCP. Every answer comes from a small sample portal "
	+ "that exists only in this server: no ArcGIS account, no credentials, no network. Say so when you report a result "
	+ "from it, so nobody mistakes a sample answer for their own portal.";

/** The Worker's fetch, when MCP_DEMO is on. */
export async function demoWorker(request: Request): Promise<Response> {
	installDemoData();
	const url = new URL(request.url);
	const path = url.pathname.replace(/\/+$/, "") || "/";

	if (path === "/health") {
		return json({ status: "ok", mode: "demo", version: VERSION, read_only: true, tools: DEMO_TOOLS.length, data: "sample" });
	}
	const address = request.headers.get("cf-connecting-ip") ?? "unknown";
	if (!allowed(address)) {
		return json({ error: "rate_limited", message: `The demo answers ${LIMIT_PER_MINUTE} requests a minute per address. `
			+ "Try again in a moment." }, 429);
	}
	if (path === "/" || path === "/index.html") {
		return new Response(demoPage(DEMO_TOOLS, VERSION), { headers: { "content-type": "text/html; charset=utf-8" } });
	}
	if (path === "/demo/tools") return json({ tools: DEMO_TOOLS, read_only: true });
	if (path === "/demo/call" && request.method === "POST") {
		let parsed: any;
		try {
			parsed = await request.json();
		} catch {
			return json({ ok: false, error: "Body must be JSON: {tool, args}.", code: "bad_request" }, 400);
		}
		return json(await invokeDemoTool(String(parsed?.tool ?? ""), parsed?.args ?? {}));
	}
	if (path === "/mcp") {
		const server = new McpServer(MCP_SERVER_INFO, { instructions: DEMO_INSTRUCTIONS });
		registerTools(server, { ...DEMO_PROPS }, [], 50, { policy: DEMO_POLICY });
		registerPrompts(server);
		const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined,
			enableDnsRebindingProtection: true, allowedHosts: [url.host] });
		await server.connect(transport);
		try {
			// the body is read here, before the server closes: an SSE answer is a stream, and returning it unread would
			// hand the runtime a stream whose producer is already shut
			const response = await transport.handleRequest(request);
			const body = await response.text();
			return new Response(body, { status: response.status, headers: response.headers });
		} finally {
			await server.close().catch(() => undefined);
		}
	}
	return json({ error: "not_found", message: "The demo serves /, /health, /demo/tools, /demo/call and /mcp." }, 404);
}
