/**
 * ArcGIS Web MCP - a remote MCP server on Cloudflare Workers.
 *
 * The Worker is the OAuth server for MCP clients (@cloudflare/workers-oauth-provider) and an OAuth client of
 * ArcGIS: every user signs in with their own ArcGIS account, and the tools act with that user's permissions.
 * The ArcGIS tokens live only in the grant's props, which the provider stores encrypted.
 */
import OAuthProvider, { GrantType, OAuthError, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { type ArcGISProps, ArcGISError, refreshAccessToken } from "./arcgis";
import { ArcGISHandler } from "./auth/handler";
import { getPasswordToken, passwordMode, type PasswordEnv } from "./auth/password";
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO } from "./pages";
import { registerPrompts } from "./prompts";
import { rateLimited } from "./rate-limit";
import { registerTools } from "./tools";
import { policyFromEnv } from "./tools/policy";

// ArcGIS authorization-code access tokens live ~30 minutes. MCP access tokens expire a little earlier, so the
// client refreshes first and tokenExchangeCallback renews the ArcGIS token on that refresh.
const ACCESS_TOKEN_TTL = 25 * 60;
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

function extraHosts(): string[] {
	return (env.ARCGIS_EXTRA_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
}

/** Cloudflare's subrequest limit per call for this account's plan (MAX_SUBREQUESTS in wrangler.jsonc). */
function maxSubrequests(): number | undefined {
	const n = Number(env.MAX_SUBREQUESTS);
	return Number.isInteger(n) && n > 5 ? n : undefined;
}

function createServer() {
	const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
	const props = getMcpAuthContext()?.props as ArcGISProps | undefined;
	if (props?.accessToken) {
		registerTools(server, props, extraHosts(), maxSubrequests(),
			{ structured: String(env.STRUCTURED_CONTENT) === "true", policy: policyFromEnv(env as unknown as Record<string, string | undefined>) });
		registerPrompts(server);
	}
	return server;
}

const mcpHandler = createMcpHandler(createServer);
const apiHandler = {
	async fetch(request: Request, bindings: Env, ctx: ExecutionContext) {
		// the OAuth provider has already checked the token and put the grant's props on ctx
		if (passwordMode(bindings)) {
			// the KV token is encrypted with a key derived from COOKIE_ENCRYPTION_KEY: without it nothing could be stored
			// safely, so say so here rather than on the first write, when a sign-in has already happened
			if (!(bindings as { COOKIE_ENCRYPTION_KEY?: string }).COOKIE_ENCRYPTION_KEY) {
				return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000,
					message: "AUTH_MODE=password needs COOKIE_ENCRYPTION_KEY: the ArcGIS token is encrypted with a key "
						+ "derived from it, and it will not be stored in the clear. Set it with "
						+ "`npx wrangler secret put COOKIE_ENCRYPTION_KEY` (openssl rand -hex 32)." } }),
				{ status: 503, headers: { "content-type": "application/json" } });
			}
			// AUTH_MODE=password: the ArcGIS token lives in KV and is renewed from the account's credentials here,
			// so every tool call uses a token that is still valid even when the grant outlives it.
			const props = (ctx as { props?: ArcGISProps }).props;
			if (props) {
				try {
					const token = await getPasswordToken(
						bindings as unknown as PasswordEnv, `${new URL(request.url).origin}/`);
					props.accessToken = token.token;
					props.expiresAt = token.expiresAt;
					props.portal = token.portal;
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return new Response(JSON.stringify({ jsonrpc: "2.0", id: null,
						error: { code: -32000, message: `ArcGIS sign-in (AUTH_MODE=password): ${message}` } }),
					{ status: 503, headers: { "content-type": "application/json" } });
				}
			}
		}
		const refused = await rateLimited(bindings.MCP_RATE_LIMITER, (ctx as { props?: ArcGISProps }).props);
		return refused ?? mcpHandler(request, bindings, ctx);
	},
} satisfies ExportedHandler<Env>;

function ttlFor(expiresAt: number): number {
	return Math.max(60, Math.min(ACCESS_TOKEN_TTL, Math.floor((expiresAt - Date.now()) / 1000) - 60));
}

export async function tokenExchange(options: TokenExchangeCallbackOptions) {
	const props = options.props as ArcGISProps;
	if (passwordMode(env)) {
		// The ArcGIS token is not part of the grant in this mode: apiHandler renews it from KV on every call.
		return { accessTokenTTL: ACCESS_TOKEN_TTL };
	}
	if (options.grantType === GrantType.AUTHORIZATION_CODE) {
		return { accessTokenTTL: ttlFor(props.expiresAt) };
	}
	if (options.grantType !== GrantType.REFRESH_TOKEN) return;
	if (props.expiresAt - Date.now() > REFRESH_MARGIN_MS) {
		return { accessTokenTTL: ttlFor(props.expiresAt) };
	}
	if (!props.refreshToken) {
		throw new OAuthError("invalid_grant", { description: "No ArcGIS refresh token; sign in again." });
	}
	try {
		const t = await refreshAccessToken({ portal: props.portal, clientId: env.ARCGIS_CLIENT_ID, refreshToken: props.refreshToken });
		const newProps: ArcGISProps = {
			...props,
			accessToken: t.access_token,
			refreshToken: t.refresh_token ?? props.refreshToken,
			expiresAt: Date.now() + t.expires_in * 1000,
		};
		return { newProps, accessTokenTTL: ttlFor(newProps.expiresAt) };
	} catch (e) {
		if (e instanceof ArcGISError && e.code === "invalid_grant") {
			throw new OAuthError("invalid_grant", { description: "ArcGIS sign-in expired or was revoked; sign in again." });
		}
		throw new OAuthError("temporarily_unavailable", {
			description: "Could not refresh the ArcGIS token; try again shortly.",
			statusCode: 503,
			headers: { "Retry-After": "30" },
		});
	}
}

export default new OAuthProvider({
	allowPlainPKCE: false,
	apiHandler,
	apiRoute: "/mcp",
	authorizeEndpoint: "/authorize",
	clientRegistrationEndpoint: "/register",
	defaultHandler: ArcGISHandler as any,
	tokenEndpoint: "/token",
	accessTokenTTL: ACCESS_TOKEN_TTL,
	tokenExchangeCallback: tokenExchange,
});
