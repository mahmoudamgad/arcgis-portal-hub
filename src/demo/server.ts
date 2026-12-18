/**
 * The demo server: the real tools, six of the read ones, over the sample dataset, on a port.
 *
 * Read-only twice over: the tool list is an allowlist of read tools and the policy refuses a write action before it is
 * sent. No credentials are read from the environment and none are needed: the fetch underneath answers from the dataset
 * and refuses every other host. That is what makes it safe to put on a public URL - a demo deployment cannot act on any
 * portal, because it has no token and no network.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { MCP_SERVER_INFO, VERSION } from "../pages/identity";
import { registerPrompts } from "../prompts";
import { registerTools } from "../tools";
import { installDemoFetch } from "./fetch";
import { demoPage } from "./page";
import { DEMO_POLICY, DEMO_PROPS, DEMO_TOOLS, installDemoData, invokeDemoTool } from "./tools";

// the tool surface lives in ./tools so the Worker entry can use it without the Node server
export { DEMO_POLICY, DEMO_PROPS, DEMO_TOOLS, invokeDemoTool } from "./tools";

/** 120 requests a minute per address: enough for a person trying it, not enough to be a load test. */
const LIMIT_PER_MINUTE = 120;
const hits = new Map<string, { count: number; reset: number }>();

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

const MAX_BODY = 256 * 1024;

async function body(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of req) {
		total += (chunk as Buffer).length;
		if (total > MAX_BODY) throw new Error("body too large");
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}

function send(res: ServerResponse, status: number, type: string, text: string): void {
	res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
	res.end(text);
}

export type DemoServerOptions = { host: string; port: number; allowedHosts?: string[] };

export function createDemoServer(options: DemoServerOptions): Server {
	return createServer((req, res) => {
		void handle(req, res).catch((error) => {
			if (res.headersSent) { res.end(); return; }
			process.stderr.write(`[arcgis-web-mcp demo] ${req.method ?? "?"} ${req.url ?? "?"} failed: `
				+ `${error instanceof Error ? error.message : String(error)}\n`);
			send(res, 500, "application/json", JSON.stringify({ error: "internal_error" }));
		});
	});

	async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const path = (req.url ?? "/").split("?")[0].replace(/\/+$/, "") || "/";
		const address = req.socket.remoteAddress ?? "unknown";
		if (path === "/health") {
			send(res, 200, "application/json", JSON.stringify({ status: "ok", mode: "demo", version: VERSION, read_only: true,
				tools: DEMO_TOOLS.length, data: "sample" }));
			return;
		}
		if (!allowed(address)) {
			send(res, 429, "application/json", JSON.stringify({ error: "rate_limited",
				message: `The demo answers ${LIMIT_PER_MINUTE} requests a minute per address. Try again in a moment.` }));
			return;
		}
		if (path === "/" || path === "/index.html") {
			send(res, 200, "text/html; charset=utf-8", demoPage(DEMO_TOOLS, VERSION));
			return;
		}
		if (path === "/demo/tools") {
			send(res, 200, "application/json", JSON.stringify({ tools: DEMO_TOOLS, read_only: true }));
			return;
		}
		if (path === "/demo/call" && req.method === "POST") {
			let parsed: any;
			try {
				parsed = JSON.parse(await body(req));
			} catch {
				send(res, 400, "application/json", JSON.stringify({ ok: false, error: "Body must be JSON: {tool, args}.",
					code: "bad_request" }));
				return;
			}
			const result = await invokeDemoTool(String(parsed?.tool ?? ""), parsed?.args ?? {});
			send(res, 200, "application/json", JSON.stringify(result));
			return;
		}
		if (path === "/mcp") {
			const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS_FOR_DEMO });
			registerTools(server, { ...DEMO_PROPS }, [], 50, { policy: DEMO_POLICY });
			registerPrompts(server);
			const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined,
				enableDnsRebindingProtection: true, allowedHosts: options.allowedHosts });
			await server.connect(transport);
			try {
				const headers = new Headers();
				for (const [name, value] of Object.entries(req.headers)) {
					if (value === undefined) continue;
					for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
				}
				const text = req.method === "GET" || req.method === "HEAD" ? undefined : await body(req);
				const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url ?? "/mcp"}`, {
					method: req.method ?? "GET", headers, ...(text ? { body: text } : {}) });
				const response = await transport.handleRequest(request);
				res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
				if (response.body) {
					const reader = response.body.getReader();
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						res.write(Buffer.from(value));
					}
				}
				res.end();
			} finally {
				await server.close().catch(() => undefined);
			}
			return;
		}
		send(res, 404, "application/json", JSON.stringify({ error: "not_found",
			message: "The demo serves /, /health, /demo/tools, /demo/call and /mcp." }));
	}
}

const MCP_INSTRUCTIONS_FOR_DEMO = "This is the read-only demo of ArcGIS Web MCP. Every answer comes from a small sample "
	+ "portal that exists only in this server: no ArcGIS account, no credentials, no network. Say so when you report a "
	+ "result from it, so nobody mistakes a sample answer for their own portal.";

/** Starts the demo: the fetch is replaced first, so nothing in the process can reach ArcGIS even before the port opens. */
export async function startDemo(env: Record<string, string | undefined>): Promise<{ host: string; port: number }> {
	const host = String(env.MCP_HTTP_HOST ?? "").trim() || "127.0.0.1";
	const port = Number(env.MCP_HTTP_PORT ?? 8787);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`MCP_HTTP_PORT must be a port number (got "${env.MCP_HTTP_PORT}").`);
	installDemoData();
	installDemoFetch();
	const extra = String(env.MCP_HTTP_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
	const server = createDemoServer({ host, port, allowedHosts: [...extra, host, "localhost", "127.0.0.1"] });
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, host, () => resolve());
	});
	process.stderr.write(`[arcgis-web-mcp demo] read-only demo on http://${host}:${port}/ (sample data, no portal, no network)\n`);
	return { host, port };
}
