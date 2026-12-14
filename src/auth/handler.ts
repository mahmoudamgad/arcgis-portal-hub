/**
 * Sign-in with ArcGIS for MCP clients (the OAuthProvider's defaultHandler).
 *
 * MCP client -> /authorize (consent page, CSRF-protected) -> ArcGIS /oauth2/authorize (code + PKCE S256)
 * -> /callback (state checked against KV AND this browser's cookie, code exchanged with the verifier)
 * -> completeAuthorization(props) -> a short "connected" page that continues to the MCP client with its own code.
 *
 * Adapted from Cloudflare's remote-mcp-github-oauth demo; consent/CSRF/state/cookie helpers are its
 * workers-oauth-utils.ts. The PKCE verifier is kept server-side in KV for 10 minutes, never sent to the browser.
 */
import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import {
	type ArcGISProps,
	arcgisRequest,
	authorizeUrl,
	challengeFor,
	exchangeCode,
	accessKeyTag,
	grantUserId,
	randomVerifier,
	sharingUrl,
} from "../arcgis";
import type { Limiter } from "../rate-limit";
import {
	addApprovedClient,
	bindStateToSession,
	createOAuthState,
	generateCSRFProtection,
	isClientApproved,
	OAuthError,
	renderApprovalDialog,
	validateCSRFToken,
	validateOAuthState,
} from "./oauth-utils";
import { type ContactEnv, handleContact } from "../contact";
import {
	getPasswordToken,
	passwordMode,
	passwordPage,
	PASSWORD_HEADERS,
	sameSecret,
	type PasswordEnv,
} from "./password";
import {
	AUTHOR,
	clientDisplay,
	HOME_CSS,
	HOME_CSS_HEADERS,
	HOME_HEADERS,
	homePage,
	type Message,
	MESSAGE_HEADERS,
	messagePage,
	VERSION,
} from "../pages";

/** The optional secrets AUTH_MODE=password reads; they are not in wrangler.jsonc `secrets.required`, so they may be absent. */
type PasswordSecrets = {
	MCP_ACCESS_KEY?: string;
	ARCGIS_USERNAME?: string;
	ARCGIS_PASSWORD?: string;
	ARCGIS_TOKEN_EXPIRATION?: string;
};
type Bindings = Env & { OAUTH_PROVIDER: OAuthHelpers } & PasswordSecrets;

const app = new Hono<{ Bindings: Bindings }>();
const PKCE_PREFIX = "pkce:";
const SERVER_INFO = {
	name: "ArcGIS Web MCP",
	description: "Sign in with your own ArcGIS account: the tools act with your permissions, anything irreversible "
		+ "asks you first, and this server never sees your password.",
};

export function portalUrl(env: Pick<Env, "ARCGIS_PORTAL_URL">): string {
	return (env.ARCGIS_PORTAL_URL || "https://www.arcgis.com").replace(/\/+$/, "");
}

/** A short fingerprint of a page (FNV-1a over its text, plus its length): what its ETag is made of. */
function etagOf(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
	return `"${VERSION}-${(h >>> 0).toString(36)}-${text.length.toString(36)}"`;
}

/** The body, or 304 without one when the browser already holds this exact version (compression makes the tag weak). */
function revalidated(request: Request, body: string, etag: string, headers: Record<string, string>): Response {
	const held = (request.headers.get("If-None-Match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
	const all = { ...headers, ETag: etag };
	return held.includes(etag) ? new Response(null, { status: 304, headers: all }) : new Response(body, { headers: all });
}

/**
 * The documentation app is one page for every route and every visitor of an origin: about 300 KB of HTML that used to
 * be rebuilt for each request. It is built once per origin for the life of the isolate and kept with its ETag.
 */
const docsPages = new Map<string, { html: string; etag: string }>();
function docsPage(request: Request): Response {
	const origin = new URL(request.url).origin;
	let page = docsPages.get(origin);
	if (!page) {
		const html = homePage(origin, AUTHOR);
		page = { html, etag: etagOf(html) };
		if (docsPages.size >= 8) docsPages.clear(); // a Worker answers on a handful of hostnames
		docsPages.set(origin, page);
	}
	return revalidated(request, page.html, page.etag, HOME_HEADERS);
}

/** Every documentation route serves the same single-page app, which shows the page its path names. */
export const DOC_ROUTES = ["/", "/overview", "/architecture", "/connect", "/apps", "/agent-skills", "/tools", "/security",
	"/limits", "/contact", "/about", "/tools/:tool", "/tools-*"];
for (const route of DOC_ROUTES) app.get(route, (c) => docsPage(c.req.raw));

const CSS_ETAG = etagOf(HOME_CSS);
app.get("/home.css", (c) => revalidated(c.req.raw, HOME_CSS, CSS_ETAG, HOME_CSS_HEADERS));
app.post("/contact", (c) => handleContact(c.req.raw, c.env as Bindings & ContactEnv));

function statusPage(status: number, message: Message, headers: Record<string, string> = {}) {
	return new Response(messagePage(message, AUTHOR), { status, headers: { ...MESSAGE_HEADERS, ...headers } });
}

const START_AGAIN = "Start the connection again from your MCP client.";

app.get("/authorize", async (c) => {
	const oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
	const { clientId } = oauthReqInfo;
	if (!clientId) return c.text("Invalid request", 400);

	// AUTH_MODE=password: the portal account is fixed, so one access-key form replaces the ArcGIS sign-in.
	if (passwordMode(c.env)) return passwordForm(c.env, oauthReqInfo);

	if (await isClientApproved(c.req.raw, clientId, c.env.COOKIE_ENCRYPTION_KEY)) {
		const { stateToken } = await createOAuthState(oauthReqInfo, c.env.OAUTH_KV);
		const { setCookie } = await bindStateToSession(stateToken);
		return redirectToArcGIS(c.req.raw, c.env, stateToken, { "Set-Cookie": setCookie });
	}

	const { token: csrfToken, setCookie } = generateCSRFProtection();
	return renderApprovalDialog(c.req.raw, {
		client: await c.env.OAUTH_PROVIDER.lookupClient(clientId),
		csrfToken,
		server: { ...SERVER_INFO, author: AUTHOR },
		setCookie,
		state: { oauthReqInfo },
	});
});

app.post("/authorize", async (c) => {
	try {
		const formData = await c.req.raw.formData();
		validateCSRFToken(formData, c.req.raw);
		const encodedState = formData.get("state");
		if (!encodedState || typeof encodedState !== "string") return c.text("Missing state in form data", 400);

		let state: { oauthReqInfo?: AuthRequest };
		try {
			state = JSON.parse(atob(encodedState));
		} catch {
			return c.text("Invalid state data", 400);
		}
		if (!state.oauthReqInfo?.clientId) return c.text("Invalid request", 400);

		const approvedCookie = await addApprovedClient(c.req.raw, state.oauthReqInfo.clientId, c.env.COOKIE_ENCRYPTION_KEY);
		const { stateToken } = await createOAuthState(state.oauthReqInfo, c.env.OAUTH_KV);
		const { setCookie: sessionCookie } = await bindStateToSession(stateToken);
		const headers = new Headers();
		headers.append("Set-Cookie", approvedCookie);
		headers.append("Set-Cookie", sessionCookie);
		return redirectToArcGIS(c.req.raw, c.env, stateToken, Object.fromEntries(headers));
	} catch (error) {
		if (error instanceof OAuthError) return error.toResponse();
		return c.text("Internal server error", 500);
	}
});

/**
 * The consent step of AUTH_MODE=password: an access-key form instead of the ArcGIS OAuth redirect.
 * The key (MCP_ACCESS_KEY) is what keeps anyone who finds this Worker's URL out of the fixed account.
 */
async function passwordForm(
	env: Bindings,
	oauthReqInfo: AuthRequest,
	problem?: string,
	status = 200,
): Promise<Response> {
	const { token: csrfToken, setCookie } = generateCSRFProtection();
	const client = await env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId).catch(() => null);
	const html = passwordPage({
		clientName: client?.clientName ?? null,
		csrfToken,
		state: btoa(JSON.stringify({ oauthReqInfo })),
		error: problem ?? null,
	});
	return new Response(html, { status, headers: { ...PASSWORD_HEADERS, "Set-Cookie": setCookie } });
}

app.post("/authorize/password", async (c) => {
	let oauthReqInfo: AuthRequest;
	let clearCookie: string;
	let accessKey: string;
	try {
		const formData = await c.req.raw.formData();
		clearCookie = validateCSRFToken(formData, c.req.raw).clearCookie;
		accessKey = String(formData.get("access_key") ?? "");
		const encodedState = formData.get("state");
		if (!encodedState || typeof encodedState !== "string") return c.text("Missing state in form data", 400);
		let state: { oauthReqInfo?: AuthRequest };
		try {
			state = JSON.parse(atob(encodedState));
		} catch {
			return c.text("Invalid state data", 400);
		}
		if (!state.oauthReqInfo?.clientId) return c.text("Invalid request", 400);
		oauthReqInfo = state.oauthReqInfo;
	} catch (error) {
		if (error instanceof OAuthError) return error.toResponse();
		return c.text("Internal server error", 500);
	}

	const finish = (response: Response) => {
		if (clearCookie) response.headers.append("Set-Cookie", clearCookie);
		return response;
	};

	// the form is the one place a stranger can try keys: bound the attempts per address before reading the key
	const limiter = (c.env as { MCP_RATE_LIMITER?: Limiter }).MCP_RATE_LIMITER;
	if (limiter) {
		const address = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? "unknown";
		const allowed = await limiter.limit({ key: `authorize:${address}` }).then((r: { success: boolean }) => r.success).catch(() => true);
		if (!allowed) {
			return finish(new Response("Too many sign-in attempts from this address; wait a minute and try again.", {
				status: 429, headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": "60" } }));
		}
	}
	if (!c.env.MCP_ACCESS_KEY) {
		return passwordForm(c.env, oauthReqInfo,
			"MCP_ACCESS_KEY is not set on this Worker: run `npx wrangler secret put MCP_ACCESS_KEY`.", 500);
	}
	if (!(await sameSecret(accessKey, c.env.MCP_ACCESS_KEY))) {
		return passwordForm(c.env, oauthReqInfo, "That access key is not right.", 401);
	}

	const origin = new URL(c.req.url).origin;
	let props: ArcGISProps;
	try {
		// force: a sign-in always proves the credentials still work, instead of reusing a cached token.
		const token = await getPasswordToken(c.env as unknown as PasswordEnv, `${origin}/`, { force: true });
		const base = sharingUrl(token.portal);
		const [me, org] = await Promise.all([
			arcgisRequest(`${base}/community/self`, {}, token.token),
			arcgisRequest(`${base}/portals/self`, {}, token.token),
		]);
		props = {
			username: me.username ?? token.username, fullName: me.fullName ?? null, role: me.role ?? null,
			orgId: org.id ?? me.orgId ?? null, orgName: org.name ?? null, isPortal: Boolean(org.isPortal),
			portal: token.portal, accessToken: token.token, refreshToken: null, expiresAt: token.expiresAt,
		};
	} catch (error) {
		return finish(statusPage(502, { tone: "error", title: "The portal did not accept these credentials",
			lines: [error instanceof Error ? error.message : String(error), START_AGAIN] }));
	}

	const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
		metadata: { label: props.fullName ?? props.username },
		props, // encrypted by the provider; tools read it through getMcpAuthContext()
		request: oauthReqInfo,
		scope: oauthReqInfo.scope,
		userId: grantUserId(props.portal, props.username, await accessKeyTag(c.env.MCP_ACCESS_KEY)),
	});
	const client = clientDisplay((await c.env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId).catch(() => null))?.clientName);
	const who = props.fullName ? `${props.fullName} (${props.username})` : props.username;
	return finish(statusPage(200, {
		tone: "success",
		title: "Connected to ArcGIS",
		lines: [`Signed in as ${who}${props.orgName ? ` · ${props.orgName}` : ""}.`,
			`Returning you to ${client.name ?? "your MCP client"}…`],
		action: { href: redirectTo, label: client.name ? `Continue to ${client.name}` : "Continue", brand: client.brand },
		redirect: { href: redirectTo, seconds: 2 },
	}));
});

async function redirectToArcGIS(request: Request, env: Bindings, stateToken: string, headers: Record<string, string>) {
	const verifier = randomVerifier();
	await env.OAUTH_KV.put(PKCE_PREFIX + stateToken, verifier, { expirationTtl: 600 });
	const location = authorizeUrl({
		portal: portalUrl(env),
		clientId: env.ARCGIS_CLIENT_ID,
		redirectUri: new URL("/callback", request.url).href,
		state: stateToken,
		codeChallenge: await challengeFor(verifier),
	});
	return new Response(null, { status: 302, headers: { ...headers, location } });
}

app.get("/callback", async (c) => {
	let oauthReqInfo: AuthRequest;
	let clearCookie: string;
	try {
		const result = await validateOAuthState(c.req.raw, c.env.OAUTH_KV);
		oauthReqInfo = result.oauthReqInfo;
		clearCookie = result.clearCookie;
	} catch (error) {
		if (error instanceof OAuthError) return error.toResponse();
		return c.text("Internal server error", 500);
	}

	const state = c.req.query("state") ?? "";
	const verifier = await c.env.OAUTH_KV.get(PKCE_PREFIX + state);
	await c.env.OAUTH_KV.delete(PKCE_PREFIX + state);

	const upstreamError = c.req.query("error");
	if (upstreamError) {
		return statusPage(400, { tone: "error", title: "ArcGIS sign-in did not complete",
			lines: [c.req.query("error_description") ?? upstreamError, START_AGAIN] });
	}
	const code = c.req.query("code");
	if (!code || !verifier || !oauthReqInfo.clientId) {
		return statusPage(400, { tone: "error", title: "The sign-in expired",
			lines: ["The authorization code is missing, or the sign-in took longer than 10 minutes.", START_AGAIN] });
	}

	const portal = portalUrl(c.env);
	let props: ArcGISProps;
	try {
		const token = await exchangeCode({
			portal, clientId: c.env.ARCGIS_CLIENT_ID, redirectUri: new URL("/callback", c.req.url).href, code, verifier,
		});
		const base = sharingUrl(portal);
		const [me, org] = await Promise.all([
			arcgisRequest(`${base}/community/self`, {}, token.access_token),
			arcgisRequest(`${base}/portals/self`, {}, token.access_token),
		]);
		props = {
			username: me.username ?? token.username, fullName: me.fullName ?? null, role: me.role ?? null,
			orgId: org.id ?? me.orgId ?? null, orgName: org.name ?? null, isPortal: Boolean(org.isPortal), portal,
			accessToken: token.access_token, refreshToken: token.refresh_token ?? null,
			expiresAt: Date.now() + token.expires_in * 1000,
		};
	} catch (error) {
		return statusPage(502, { tone: "error", title: "ArcGIS sign-in failed",
			lines: [error instanceof Error ? error.message : String(error), START_AGAIN] });
	}

	const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
		metadata: { label: props.fullName ?? props.username },
		props, // encrypted by the provider; tools read it through getMcpAuthContext()
		request: oauthReqInfo,
		scope: oauthReqInfo.scope,
		userId: grantUserId(portal, props.username, await accessKeyTag(c.env.MCP_ACCESS_KEY)),
	});
	// A short "connected" page (with the developer credit) that continues to the client by itself after 2 s,
	// instead of a bare 302; the button covers browsers that hold back the automatic redirect (custom schemes).
	const client = clientDisplay((await c.env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId).catch(() => null))?.clientName);
	const who = props.fullName ? `${props.fullName} (${props.username})` : props.username;
	return statusPage(200, {
		tone: "success",
		title: "Connected to ArcGIS",
		lines: [`Signed in as ${who}${props.orgName ? ` · ${props.orgName}` : ""}.`,
			`Returning you to ${client.name ?? "your MCP client"}…`],
		action: { href: redirectTo, label: client.name ? `Continue to ${client.name}` : "Continue", brand: client.brand },
		redirect: { href: redirectTo, seconds: 2 },
	}, clearCookie ? { "Set-Cookie": clearCookie } : {});
});

export { app as ArcGISHandler };
