#!/usr/bin/env node
/**
 * Local entry point: the same tools over stdio, on the machine that can reach the portal.
 *
 * No Cloudflare, no Worker, no public URL. The MCP client starts this process; it signs in to the portal itself and
 * talks to ArcGIS with that token. Configure it with `.dev.vars`, `.env` or the environment:
 *
 *   ARCGIS_PORTAL_URL   https://gis.example.com/portal   (or https://www.arcgis.com)
 *   AUTH_MODE           password (default) | token | oauth
 *   ARCGIS_USERNAME / ARCGIS_PASSWORD      for AUTH_MODE=password
 *   ARCGIS_TOKEN                           for AUTH_MODE=token
 *   ARCGIS_CLIENT_ID (+ ARCGIS_CLIENT_SECRET, ARCGIS_OAUTH_PORT)  for AUTH_MODE=oauth
 *   MCP_READ_ONLY=1     expose read actions only; every write is refused before it is sent
 *   MCP_TOOLS=a,b,c     expose only these tools
 *   MCP_AUDIT_FILE      append one JSON line per call and per write to this file (rotated)
 *   MCP_AUDIT_MAX_BYTES / MCP_AUDIT_MAX_FILES   rotation size (default 10 MiB) and how many files to keep (5)
 *   MCP_HTTP_TOKEN      serve Streamable HTTP on MCP_HTTP_HOST:MCP_HTTP_PORT (default 127.0.0.1:8787), /mcp + /health
 *   MCP_HTTP_ALLOWED_HOSTS   comma-separated host[:port] values a proxy or tunnel sends; the bind address, loopback and
 *                       this machine's own name are always accepted
 *   MCP_HTTP_MAX_BODY_BYTES  largest request body accepted (default 4 MiB)
 *   MCP_DEMO=1 (or --demo)  read-only demo: sample data, no portal, no credentials, no network
 *
 * stdout carries the MCP protocol; every log line goes to stderr.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO } from "./pages/identity";
import { registerPrompts } from "./prompts";
import { registerTools } from "./tools";
import { DEFAULT_MAX_SUBREQUESTS } from "./tools/shared/context";
import { buildProps, configFromEnv, currentToken, emptyProps, installTokenRefresh, type LocalConfig, TokenManager } from "./local/auth";
import { loadEnvFiles } from "./local/env";
import { VERSION } from "./pages/identity";
import { nodeVersionProblem } from "./local/runtime";
import { fileAuditSink } from "./local/audit";
import { createHttpServer, httpConfigFromEnv } from "./local/http";
import { setAuditSink } from "./tools/shared/safety";

function note(message: string): void {
	for (const line of message.split("\n")) process.stderr.write(`[arcgis-web-mcp] ${line}\n`);
}

function describe(cfg: LocalConfig): string {
	if (cfg.mode === "password") return `AUTH_MODE=password as ${cfg.username ?? "(no ARCGIS_USERNAME)"}`;
	if (cfg.mode === "token") return "AUTH_MODE=token";
	return `AUTH_MODE=oauth with client ${cfg.clientId ?? "(no ARCGIS_CLIENT_ID)"}`;
}

async function main(): Promise<void> {
	// `--version` answers with the version and exits: the docs tell people to pin a tag and check it this way, and a
	// server that starts on stdio instead of answering leaves them with a hung terminal.
	if (process.argv.includes("--version") || process.argv.includes("-v")) {
		process.stdout.write(`${VERSION}\n`);
		return;
	}
	// First, before anything else can fail quietly: an old Node must say so, not hang.
	const tooOld = nodeVersionProblem(process.versions.node);
	if (tooOld) {
		note(tooOld);
		process.exit(1);
	}

	// The demo: read-only, sample data, no portal and no network. It answers on / (a page), /demo/call and /mcp.
	const demo = process.argv.includes("--demo") || ["1", "true", "yes", "on"].includes(String(process.env.MCP_DEMO ?? "").trim().toLowerCase());
	if (demo) {
		const { startDemo } = await import("./demo/server");
		await startDemo(process.env);
		return;
	}

	const files = loadEnvFiles();
	note(`config from ${files.length ? files.join(", ") : "the environment only"}`);

	const cfg = configFromEnv();
	note(`portal ${cfg.portal} · ${describe(cfg)}`);
	// The audit trail on disk when the operator asked for one, and stderr when they did not: stdout carries the MCP
	// protocol, so a log line written there corrupts the session (the header above says every log line goes to stderr).
	if (cfg.audit.file) {
		setAuditSink(fileAuditSink(cfg.audit.file, { maxBytes: cfg.audit.maxBytes, maxFiles: cfg.audit.maxFiles,
			warn: (message) => note(message) }));
		note(`audit log ${cfg.audit.file} (rotate at ${cfg.audit.maxBytes} bytes, keep ${cfg.audit.maxFiles})`);
	} else {
		setAuditSink((line) => process.stderr.write(`${line}\n`));
	}
	if (cfg.policy.readOnly) note("read-only: only read actions run, and a write is refused before it is sent");
	if (cfg.allowHttp) note("ARCGIS_ALLOW_HTTP=1: plain http is allowed for this portal and its ARCGIS_EXTRA_HOSTS (lab or intranet only)");

	const manager = new TokenManager(cfg, note);
	const props = emptyProps(cfg);
	installTokenRefresh(manager, props, note);

	// Sign in now so the first tool call is fast; if that fails, the reason comes back on the first call instead.
	try {
		const signedIn = await buildProps(cfg, manager);
		Object.assign(props, signedIn);
		note(`ready: ${props.username}${props.orgName ? ` (${props.orgName})` : ""}${props.role ? ` · ${props.role}` : ""}`);
	} catch (error) {
		note(`sign-in deferred: ${error instanceof Error ? error.message : String(error)}`);
	}

	// MCP_HTTP_TOKEN (or a host/port) asks for the HTTP mode: the same tools, served on a port instead of stdio
	if (process.env.MCP_HTTP_TOKEN || process.env.MCP_HTTP_PORT || process.env.MCP_HTTP_HOST) {
		const http = httpConfigFromEnv(process.env);
		const server = createHttpServer({
			token: http.token,
			policy: cfg.policy,
			extraHosts: cfg.extraHosts,
			maxSubrequests: cfg.maxSubrequests ?? DEFAULT_MAX_SUBREQUESTS,
			structured: cfg.structured,
			maxBodyBytes: http.maxBodyBytes,
			// every request signs in (or renews) first, so a server that started before the portal was reachable recovers
			props: () => ({ props, ensureFresh: () => currentToken(manager, props) }),
			allowedHosts: http.allowedHosts,
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(http.port, http.host, () => resolve());
		});
		note(`MCP ready on http://${http.host}:${http.port}/mcp (health: /health, bearer token required)`);
		note(`Host headers accepted: ${http.allowedHosts.join(", ")}`);
		return;
	}

	serveStdio(() => {
		const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
		registerTools(server, props, cfg.extraHosts, cfg.maxSubrequests ?? DEFAULT_MAX_SUBREQUESTS,
			// every tool call signs in (or renews) first, so a failed start-up is not sticky: see currentToken
			{ structured: cfg.structured, auth: () => currentToken(manager, props), policy: cfg.policy });
		registerPrompts(server);
		return server;
	});
	note("MCP ready on stdio");
}

main().catch((error) => {
	note(`fatal: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
