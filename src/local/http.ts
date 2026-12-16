/**
 * The same tools over Streamable HTTP, on plain Node: no Cloudflare, no proxy, no build step. For an operator who wants
 * the server reachable inside a network instead of started per client on stdio.
 *
 * Stateless on purpose: every HTTP request gets its own MCP server and its own transport, and nothing is kept between
 * requests, so two clients cannot share a session and a restarted server holds no half-open state. `/health` answers
 * without a token so a container probe can use it; `/mcp` requires one, because a remote tool call with a portal token
 * behind it is not something to leave open.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { hostname as machineName } from "node:os";
import { McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO, VERSION } from "../pages/identity";
import { registerPrompts } from "../prompts";
import { registerTools, TOOLS } from "../tools";
import { DEFAULT_MAX_SUBREQUESTS } from "../tools/shared/context";
import { exposedTools, type ToolPolicy } from "../tools/policy";

export type HttpOptions = {
	/** The bearer token every /mcp request must carry. No token, no server: see httpConfigFromEnv. */
	token: string;
	policy: ToolPolicy;
	extraHosts?: string[];
	maxSubrequests?: number;
	/** The portal user the tools act as, and the token they send: renewed by the caller before each request. */
	props: () => { props: any; ensureFresh: () => Promise<void> };
	structured?: boolean;
	/** Refuse anything but these hosts in the Host header (DNS-rebinding protection); defaults to the bind address. */
	allowedHosts?: string[];
	/** The largest request body accepted; a body with no cap is a way to exhaust the process. */
	maxBodyBytes?: number;
};

/** 4 MiB: a tool call is small, and a body that large is not a call this server is meant to take. */
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

/** A body over the cap: answered with 413, never buffered. */
class BodyTooLarge extends Error {}

/** 401 with the challenge a client understands, and no detail about why the token was wrong. */
function unauthorized(res: ServerResponse): void {
	const body = JSON.stringify({ error: "unauthorized", message: "Send Authorization: Bearer <MCP_HTTP_TOKEN>." });
	res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer", "content-length": Buffer.byteLength(body) });
	res.end(body);
}

/** Constant-time compare, so a wrong token cannot be found a character at a time. */
function sameToken(given: string, expected: string): boolean {
	const a = Buffer.from(given, "utf8");
	const b = Buffer.from(expected, "utf8");
	return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(req: IncomingMessage): string | null {
	const header = req.headers.authorization;
	if (!header) return null;
	const match = /^Bearer\s+(.+)$/i.exec(header.trim());
	return match ? match[1].trim() : null;
}

/** The Node request as a web Request, which is what the transport takes. */
async function toRequest(req: IncomingMessage, host: string, maxBytes = MAX_REQUEST_BYTES): Promise<Request> {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of req) {
		total += (chunk as Buffer).length;
		if (total > maxBytes) throw new BodyTooLarge(`body over ${maxBytes} bytes`);
		chunks.push(chunk as Buffer);
	}
	const body = chunks.length ? Buffer.concat(chunks) : undefined;
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) {
		if (value === undefined) continue;
		for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
	}
	const url = `http://${host}${req.url ?? "/"}`;
	return new Request(url, { method: req.method ?? "GET", headers, ...(body ? { body } : {}) });
}

async function write(res: ServerResponse, response: Response): Promise<void> {
	res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
	// a streamed body (SSE) is passed through as it arrives; a JSON body is small and buffered
	if (response.body) {
		const reader = response.body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			res.write(Buffer.from(value));
		}
	}
	res.end();
}

export function createHttpServer(options: HttpOptions): Server {
	const exposed = exposedTools(TOOLS, options.policy);
	return createServer((req, res) => {
		void handle(req, res).catch((error) => {
			if (res.headersSent) {
				res.end();
				return;
			}
			if (error instanceof BodyTooLarge) {
				const body = JSON.stringify({ error: "payload_too_large",
					message: `Request bodies are capped at ${options.maxBodyBytes ?? MAX_REQUEST_BYTES} bytes.` });
				res.writeHead(413, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
				res.end(body);
				return;
			}
			// the detail goes to the operator's log, not to the caller: an internal message can name hosts, paths or state
			process.stderr.write(`[arcgis-web-mcp] ${req.method ?? "?"} ${req.url ?? "?"} failed: `
				+ `${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
			const body = JSON.stringify({ error: "internal_error", message: "The server could not handle this request." });
			res.writeHead(500, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
			res.end(body);
		});
	});

	async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const path = (req.url ?? "/").split("?")[0].replace(/\/+$/, "") || "/";
		if (path === "/health") {
			// no token: a probe needs an answer, and this answer says nothing about the portal or the user
			const body = JSON.stringify({ status: "ok", version: VERSION, read_only: options.policy.readOnly, tools: exposed.length });
			res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
			res.end(body);
			return;
		}
		if (path !== "/mcp") {
			res.writeHead(404, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "not_found" }));
			return;
		}
		const given = bearer(req);
		if (!given || !sameToken(given, options.token)) {
			unauthorized(res);
			return;
		}
		// one server, one transport, one request: nothing survives this exchange
		const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
		const { props, ensureFresh } = options.props();
		registerTools(server, props, options.extraHosts ?? [], options.maxSubrequests ?? DEFAULT_MAX_SUBREQUESTS,
			{ structured: options.structured, auth: ensureFresh, policy: options.policy });
		registerPrompts(server);
		const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined,
			enableDnsRebindingProtection: true, allowedHosts: options.allowedHosts });
		await server.connect(transport);
		try {
			const response = await transport.handleRequest(await toRequest(req, req.headers.host ?? "localhost",
				options.maxBodyBytes));
			await write(res, response);
		} finally {
			await server.close().catch(() => undefined);
		}
	}
}

/**
 * The Host headers this server answers to. The transport compares the header exactly, port included, so the bind address
 * alone is not enough: with MCP_HTTP_HOST=0.0.0.0 a remote request carries the machine's own name, and without it every
 * remote call is refused. MCP_HTTP_ALLOWED_HOSTS adds the name a proxy, tunnel or load balancer sends.
 */
export function allowedHostsFor(host: string, port: number, extra: string[] = [], name = machineName()): string[] {
	const hosts = new Set<string>();
	for (const base of [...extra, host, "127.0.0.1", "localhost", "[::1]", name]) {
		const clean = String(base ?? "").trim().toLowerCase();
		if (!clean) continue;
		hosts.add(clean);
		hosts.add(`${clean}:${port}`);
	}
	return [...hosts];
}

/** MCP_HTTP_TOKEN is required: a server that can write to a portal does not run without one. */
export function httpConfigFromEnv(env: Record<string, string | undefined>): { host: string; port: number; token: string;
	allowedHosts: string[]; maxBodyBytes: number } {
	const host = String(env.MCP_HTTP_HOST ?? "").trim() || "127.0.0.1";
	const port = Number(env.MCP_HTTP_PORT ?? 8787);
	const token = String(env.MCP_HTTP_TOKEN ?? "").trim();
	const extraHosts = String(env.MCP_HTTP_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
	const maxBodyBytes = Number(env.MCP_HTTP_MAX_BODY_BYTES ?? MAX_REQUEST_BYTES);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`MCP_HTTP_PORT must be a port number (got "${env.MCP_HTTP_PORT}").`);
	if (token.length < 16) {
		throw new Error("MCP_HTTP_TOKEN is required for HTTP mode and must be at least 16 characters (openssl rand -hex 32): "
			+ "the server holds a portal token, and an open endpoint would let anyone use it.");
	}
	if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1024) {
		throw new Error(`MCP_HTTP_MAX_BODY_BYTES must be a byte count of at least 1024 (got "${env.MCP_HTTP_MAX_BODY_BYTES}").`);
	}
	return { host, port, token, allowedHosts: allowedHostsFor(host, port, extraHosts), maxBodyBytes };
}
