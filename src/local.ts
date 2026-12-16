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

	const files = loadEnvFiles();
	note(`config from ${files.length ? files.join(", ") : "the environment only"}`);

	const cfg = configFromEnv();
	note(`portal ${cfg.portal} · ${describe(cfg)}`);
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

	serveStdio(() => {
		const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
		registerTools(server, props, cfg.extraHosts, cfg.maxSubrequests ?? DEFAULT_MAX_SUBREQUESTS,
			// every tool call signs in (or renews) first, so a failed start-up is not sticky: see currentToken
			{ structured: cfg.structured, auth: () => currentToken(manager, props) });
		registerPrompts(server);
		return server;
	});
	note("MCP ready on stdio");
}

main().catch((error) => {
	note(`fatal: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
