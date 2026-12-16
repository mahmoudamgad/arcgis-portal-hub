/**
 * Sign-in for the local (stdio) server: no Cloudflare, no browser redirect unless AUTH_MODE=oauth.
 *
 * Three modes, chosen with AUTH_MODE:
 *   password (default)  ARCGIS_USERNAME + ARCGIS_PASSWORD -> POST {portal}/sharing/rest/generateToken, renewed before
 *                       it expires (and once more if the portal answers 498).
 *   token               ARCGIS_TOKEN, a token you already have (from the portal's token page or your own app). It cannot
 *                       be renewed here, so an expired token stops the server with a clear message.
 *   oauth               ArcGIS OAuth 2.0 authorization code + PKCE with a loopback callback on this machine
 *                       (ARCGIS_CLIENT_ID, redirect URI http://localhost:<ARCGIS_OAUTH_PORT>/callback), tokens cached in
 *                       ~/.arcgis-web-mcp and refreshed with the refresh token.
 *
 * Facts this relies on (Esri's REST reference): generateToken takes username, password, client=referer, referer and
 * expiration (minutes, default 60); ArcGIS answers HTTP 200 with {"error":{...}} and code 498 means the token expired.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ArcGISProps, ArcGISError, arcgisRequest, challengeFor, type Fetch, randomVerifier, sharingUrl } from "../arcgis";
import { policyFromEnv, type ToolPolicy } from "../tools/policy";
import { auditFileFromEnv } from "./audit";

/**
 * The platform fetch, captured before installTokenRefresh replaces globalThis.fetch: sign-in requests must not go
 * through the refreshing wrapper, or renewing the token would wait for the renewal that asked for it.
 */
const directFetch = globalThis.fetch.bind(globalThis);

export type AuthMode = "password" | "token" | "oauth";

export type LocalConfig = {
	portal: string;
	mode: AuthMode;
	username?: string;
	password?: string;
	token?: string;
	clientId?: string;
	clientSecret?: string;
	referer: string;
	expiration: number; // minutes, for generateToken
	oauthPort: number;
	extraHosts: string[];
	/** ARCGIS_ALLOW_HTTP=1: this portal is a lab/intranet portal on plain http, so http reaches its allowed hosts. */
	allowHttp: boolean;
	maxSubrequests?: number;
	structured: boolean;
	/** What this deployment exposes: MCP_READ_ONLY and MCP_TOOLS, read once at start-up. */
	policy: ToolPolicy;
	/** Where the audit lines go: MCP_AUDIT_FILE, or the console when unset. */
	audit: { file?: string; maxBytes: number; maxFiles: number };
};

const env = (name: string): string | undefined => {
	const value = process.env[name]?.trim();
	return value ? value : undefined;
};

export function configFromEnv(): LocalConfig {
	const portal = (env("ARCGIS_PORTAL_URL") || "https://www.arcgis.com").replace(/\/+$/, "");
	// a password or a token over plain http travels in the clear: refuse it unless the operator says this is a lab.
	// The flag is not just the start-up check: it also lets the host allowlist accept http for the portal and the
	// hosts listed in ARCGIS_EXTRA_HOSTS, so a lab portal works end to end instead of signing in and then refusing
	// every call (see hostAllowed).
	const allowHttp = env("ARCGIS_ALLOW_HTTP") === "1";
	if (!/^https:\/\//i.test(portal) && !allowHttp) {
		throw new Error(`ARCGIS_PORTAL_URL must be https (got "${portal}"). For a lab portal without TLS, set ARCGIS_ALLOW_HTTP=1.`);
	}
	const mode = (env("AUTH_MODE") || "password").toLowerCase() as AuthMode;
	if (!["password", "token", "oauth"].includes(mode)) {
		throw new Error(`AUTH_MODE must be password, token or oauth (got "${mode}").`);
	}
	const expiration = Number(env("ARCGIS_TOKEN_EXPIRATION")) || 120;
	return {
		portal,
		mode,
		username: env("ARCGIS_USERNAME"),
		password: env("ARCGIS_PASSWORD"),
		token: env("ARCGIS_TOKEN"),
		clientId: env("ARCGIS_CLIENT_ID"),
		clientSecret: env("ARCGIS_CLIENT_SECRET"),
		referer: env("ARCGIS_REFERER") || "http://localhost:3000",
		expiration,
		oauthPort: Number(env("ARCGIS_OAUTH_PORT")) || 8765,
		extraHosts: (env("ARCGIS_EXTRA_HOSTS") || "").split(",").map((h) => h.trim()).filter(Boolean),
		allowHttp,
		maxSubrequests: Number(env("MAX_SUBREQUESTS")) || undefined,
		structured: (env("STRUCTURED_CONTENT") || "false").toLowerCase() === "true",
		policy: policyFromEnv(process.env),
		audit: auditFileFromEnv(process.env),
	};
}

type CachedTokens = { portal: string; accessToken: string; refreshToken: string | null; expiresAt: number };

/** Where OAuth tokens are kept between runs (one file per portal, readable by you only). */
function tokenCacheFile(portal: string): string {
	const dir = join(homedir(), ".arcgis-web-mcp");
	const name = createHash("sha256").update(portal).digest("hex").slice(0, 16);
	return join(dir, `tokens-${name}.json`);
}

function readCachedTokens(portal: string): CachedTokens | null {
	const file = tokenCacheFile(portal);
	if (!existsSync(file)) return null;
	try {
		return JSON.parse(readFileSync(file, "utf8")) as CachedTokens;
	} catch {
		return null;
	}
}

function writeCachedTokens(tokens: CachedTokens): void {
	const dir = join(homedir(), ".arcgis-web-mcp");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = tokenCacheFile(tokens.portal);
	writeFileSync(file, JSON.stringify(tokens, null, 2), { mode: 0o600 });
	try {
		chmodSync(file, 0o600);
	} catch {
		// Windows ignores chmod; the file is still under the user's profile.
	}
}

const RENEW_MARGIN_MS = 5 * 60 * 1000;

/**
 * The token service the portal names in /sharing/rest/info (`authInfo.tokenServicesUrl`), or null when it names none.
 * A federated portal can point at its owning system's host, which is not the portal URL the user configured.
 */
export function tokenServiceFrom(info: any): string | null {
	const url = info?.authInfo?.tokenServicesUrl;
	if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
	return url.replace(/\/+$/, "");
}

/** Holds the ArcGIS token for the life of the process and renews it when it is close to expiring. */
export class TokenManager {
	private accessToken = "";
	private expiresAt = 0;
	/** The ArcGIS OAuth refresh token, when the mode has one. */
	refreshToken: string | null = null;
	private pending: Promise<void> | null = null;
	private tokenService: string | null = null;
	readonly note: (message: string) => void;

	constructor(
		private readonly cfg: LocalConfig,
		note: (message: string) => void = () => undefined,
		/** The platform fetch, unless a test hands in its own: sign-in must not go through the refreshing wrapper. */
		private readonly fetchImpl: Fetch = directFetch,
	) {
		this.note = note;
	}

	get token(): string {
		return this.accessToken;
	}

	get expiry(): number {
		return this.expiresAt;
	}

	get expirySeconds(): number {
		return Math.max(0, Math.round((this.expiresAt - Date.now()) / 1000));
	}

	/** Signs in once (the first call wins, later callers wait for the same promise). */
	async start(): Promise<void> {
		this.pending ??= this.signIn().finally(() => {
			this.pending = null;
		});
		return this.pending;
	}

	async ensureFresh(): Promise<void> {
		if (this.accessToken && this.expiresAt - Date.now() > RENEW_MARGIN_MS) return;
		await this.start();
	}

	/** A new token after the portal refused the old one (code 498) or before it expires. */
	async refresh(): Promise<void> {
		this.pending ??= this.renew().finally(() => {
			this.pending = null;
		});
		return this.pending;
	}

	private async signIn(): Promise<void> {
		if (this.cfg.mode === "token") {
			if (!this.cfg.token) {
				throw new ArcGISError(
					"AUTH_MODE=token needs ARCGIS_TOKEN (a token from your portal, e.g. {portal}/sharing/rest/generateToken).",
					"missing_credentials",
				);
			}
			this.accessToken = this.cfg.token;
			this.expiresAt = Date.now() + 24 * 60 * 60 * 1000; // unknown lifetime: use it until the portal refuses it
			return;
		}
		if (this.cfg.mode === "password") return this.signInWithPassword();
		return this.signInWithOAuth();
	}

	private async renew(): Promise<void> {
		if (this.cfg.mode === "password") return this.signInWithPassword();
		if (this.cfg.mode === "oauth") return this.refreshOAuth();
		throw new ArcGISError(
			"ARCGIS_TOKEN was refused by the portal (code 498) and cannot be renewed: AUTH_MODE=token has no credentials. "
			+ "Get a fresh token, or use AUTH_MODE=password or AUTH_MODE=oauth.",
			"token_expired",
		);
	}

	private async signInWithPassword(): Promise<void> {
		if (!this.cfg.username || !this.cfg.password) {
			throw new ArcGISError(
				"AUTH_MODE=password needs ARCGIS_USERNAME and ARCGIS_PASSWORD (in .dev.vars, .env or the environment).",
				"missing_credentials",
			);
		}
		const data = await arcgisRequest(await this.tokenServiceUrl(), {
			username: this.cfg.username,
			password: this.cfg.password,
			client: "referer",
			referer: this.cfg.referer,
			expiration: this.cfg.expiration,
		}, null, this.fetchImpl);
		if (!data?.token) throw new ArcGISError("The portal returned no token for these credentials.", "no_token");
		this.accessToken = data.token;
		this.expiresAt = Number(data.expires) > 0 ? Number(data.expires) : Date.now() + this.cfg.expiration * 60_000;
		this.note(`signed in as ${this.cfg.username} (token valid for ${Math.round((this.expiresAt - Date.now()) / 60_000)} min)`);
	}

	/**
	 * Where generateToken lives. The portal names it in /sharing/rest/info, and that answer wins: building
	 * "<portal>/sharing/rest/generateToken" is only right when the portal does not answer, because a federated portal's
	 * token service can sit on the owning system's host rather than on the portal URL the user configured.
	 */
	private async tokenServiceUrl(): Promise<string> {
		if (this.tokenService) return this.tokenService;
		const fallback = `${sharingUrl(this.cfg.portal)}/generateToken`;
		try {
			const info = await arcgisRequest(`${sharingUrl(this.cfg.portal)}/info`, {}, null, this.fetchImpl);
			const named = tokenServiceFrom(info);
			if (named) {
				this.tokenService = named;
				const namedHost = new URL(named).hostname;
				const portalHost = new URL(this.cfg.portal).hostname;
				if (namedHost !== portalHost) {
					this.note(`the portal's token service is on ${namedHost}, not ${portalHost}: the credentials go there, `
						+ "which is what the portal itself directs");
				}
				return named;
			}
			this.note(`${sharingUrl(this.cfg.portal)}/info names no tokenServicesUrl; using the portal's own generateToken`);
		} catch (error) {
			this.note(`could not read ${sharingUrl(this.cfg.portal)}/info (${error instanceof Error ? error.message : String(error)}); `
				+ "using the portal's own generateToken");
		}
		this.tokenService = fallback;
		return fallback;
	}

	private async signInWithOAuth(): Promise<void> {
		if (!this.cfg.clientId) {
			throw new ArcGISError(
				"AUTH_MODE=oauth needs ARCGIS_CLIENT_ID (an OAuth app in your portal whose redirect URI is "
				+ `http://localhost:${this.cfg.oauthPort}/callback).`,
				"missing_credentials",
			);
		}
		const cached = readCachedTokens(this.cfg.portal);
		if (cached?.accessToken && cached.expiresAt - Date.now() > RENEW_MARGIN_MS) {
			this.accessToken = cached.accessToken;
			this.refreshToken = cached.refreshToken;
			this.expiresAt = cached.expiresAt;
			this.note(`reused the cached sign-in (valid for ${Math.round((this.expiresAt - Date.now()) / 60_000)} min)`);
			return;
		}
		if (cached?.refreshToken) {
			this.refreshToken = cached.refreshToken;
			try {
				await this.refreshOAuth();
				return;
			} catch {
				this.note("the cached refresh token was refused, opening the browser sign-in");
			}
		}

		const verifier = randomVerifier();
		const challenge = await challengeFor(verifier);
		const state = randomBytes(16).toString("hex");
		const redirectUri = `http://localhost:${this.cfg.oauthPort}/callback`;
		const authorizeUrl = new URL(`${this.cfg.portal}/sharing/oauth2/authorize`);
		authorizeUrl.searchParams.set("client_id", this.cfg.clientId);
		authorizeUrl.searchParams.set("response_type", "code");
		authorizeUrl.searchParams.set("redirect_uri", redirectUri);
		authorizeUrl.searchParams.set("code_challenge", challenge);
		authorizeUrl.searchParams.set("code_challenge_method", "S256");
		authorizeUrl.searchParams.set("state", state);
		authorizeUrl.searchParams.set("expiration", String(this.cfg.expiration * 60));

		const code = await waitForCallback(authorizeUrl.href, this.cfg.oauthPort, state, this.note);
		const data = await arcgisRequest(`${sharingUrl(this.cfg.portal)}/oauth2/token`, {
			client_id: this.cfg.clientId,
			client_secret: this.cfg.clientSecret,
			code,
			grant_type: "authorization_code",
			redirect_uri: redirectUri,
			code_verifier: verifier,
		}, null, this.fetchImpl);
		this.applyOAuthTokens(data);
		this.note(`signed in with ArcGIS OAuth as ${data.username ?? "your account"}`);
	}

	private async refreshOAuth(): Promise<void> {
		if (!this.refreshToken) throw new ArcGISError("No ArcGIS refresh token to renew the sign-in.", "no_refresh_token");
		const data = await arcgisRequest(`${sharingUrl(this.cfg.portal)}/oauth2/token`, {
			client_id: this.cfg.clientId,
			client_secret: this.cfg.clientSecret,
			grant_type: "refresh_token",
			refresh_token: this.refreshToken,
		}, null, this.fetchImpl);
		this.applyOAuthTokens(data);
		this.note("renewed the ArcGIS OAuth token");
	}

	private applyOAuthTokens(data: any): void {
		if (!data?.access_token) throw new ArcGISError("The portal returned no access token.", "no_token");
		this.accessToken = data.access_token;
		this.refreshToken = data.refresh_token ?? this.refreshToken;
		this.expiresAt = Date.now() + (Number(data.expires_in) || 1800) * 1000;
		writeCachedTokens({ portal: this.cfg.portal, accessToken: this.accessToken,
			refreshToken: this.refreshToken, expiresAt: this.expiresAt });
	}
}

/**
 * Starts the loopback server, opens (or prints) the ArcGIS sign-in page and resolves with the authorization code.
 * The browser is optional: the URL is printed on stderr, so a headless machine still works.
 */
async function waitForCallback(
	authorizeUrl: string,
	port: number,
	expectedState: string,
	note: (message: string) => void,
): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const server = createServer((req, res) => {
			const url = new URL(req.url ?? "/", `http://localhost:${port}`);
			if (url.pathname !== "/callback") {
				res.writeHead(404).end("Not found");
				return;
			}
			const error = url.searchParams.get("error");
			const code = url.searchParams.get("code");
			const state = url.searchParams.get("state");
			const finish = (status: number, body: string) => {
				res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(body);
				clearTimeout(timer);
				server.close();
			};
			if (error) {
				finish(400, `ArcGIS refused the sign-in: ${error} ${url.searchParams.get("error_description") ?? ""}`);
				reject(new ArcGISError(`ArcGIS sign-in refused: ${error}`, "oauth_error"));
				return;
			}
			if (state !== expectedState) {
				finish(400, "The state did not match; start again.");
				reject(new ArcGISError("The OAuth state did not match the one this server sent.", "oauth_state"));
				return;
			}
			if (!code) {
				finish(400, "No authorization code in the callback.");
				reject(new ArcGISError("The callback carried no authorization code.", "oauth_code"));
				return;
			}
			finish(200, "Signed in. You can close this tab and return to your MCP client.");
			resolve(code);
		});
		const timer = setTimeout(() => {
			server.close();
			reject(new ArcGISError(`No sign-in after 5 minutes. Open this URL yourself:\n${authorizeUrl}`, "oauth_timeout"));
		}, 5 * 60 * 1000);
		server.on("error", (err) => {
			clearTimeout(timer);
			reject(new ArcGISError(`Could not listen on http://localhost:${port}: ${err.message}`, "oauth_port"));
		});
		server.listen(port, "127.0.0.1", () => {
			note(`open this URL to sign in with ArcGIS:\n${authorizeUrl}`);
			openBrowser(authorizeUrl);
		});
	});
}

/** Best effort: the printed URL is the reliable path. */
function openBrowser(url: string): void {
	const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
	try {
		spawn(command, [url], { stdio: "ignore", detached: true }).unref();
	} catch {
		// no browser helper on this machine; the URL is printed
	}
}

/** Reads who is signed in (community/self + portals/self) into the props every tool call receives. */
export async function buildProps(cfg: LocalConfig, manager: TokenManager): Promise<ArcGISProps> {
	await manager.ensureFresh();
	const base = sharingUrl(cfg.portal);
	const [me, org] = await Promise.all([
		arcgisRequest(`${base}/community/self`, {}, manager.token, directFetch),
		arcgisRequest(`${base}/portals/self`, {}, manager.token, directFetch),
	]);
	return {
		username: me.username ?? cfg.username ?? "unknown",
		fullName: me.fullName ?? null,
		role: me.role ?? null,
		orgId: org.id ?? me.orgId ?? null,
		orgName: org.name ?? null,
		isPortal: Boolean(org.isPortal),
		portal: cfg.portal,
		allowHttp: cfg.allowHttp,
		accessToken: manager.token,
		refreshToken: manager.refreshToken,
		expiresAt: manager.expiry,
	};
}

/**
 * Before every ArcGIS request: sign in if there is no token yet, renew when it is close to expiry, and copy the token
 * into the shared props so the request that follows carries it. A start-up sign-in that failed (the portal was down)
 * is retried here, on the next call, instead of leaving the session stuck as "not signed in".
 */
export async function currentToken(manager: TokenManager, props: ArcGISProps): Promise<void> {
	await manager.ensureFresh();
	props.accessToken = manager.token;
	props.expiresAt = manager.expiry;
}

/** Placeholder props before the first sign-in, so the MCP handshake never waits for the portal. */
export function emptyProps(cfg: LocalConfig): ArcGISProps {
	return {
		username: cfg.username ?? "not signed in yet",
		fullName: null,
		role: null,
		orgId: null,
		orgName: null,
		isPortal: true,
		portal: cfg.portal,
		allowHttp: cfg.allowHttp,
		accessToken: "",
		refreshToken: null,
		expiresAt: 0,
	};
}

/**
 * Signs in lazily and keeps `props` current: before every ArcGIS request the token is renewed when it is close to
 * expiring, and a response carrying code 498 (expired token) is retried once with a fresh token.
 * Form-encoded, header-authenticated and plain GET requests are replayed; multipart uploads are not.
 */
export function installTokenRefresh(manager: TokenManager, props: ArcGISProps, note: (message: string) => void): void {
	const original = globalThis.fetch.bind(globalThis);
	let busy = false;
	globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		if (busy) return original(input as RequestInfo, init); // a sign-in request of our own: pass it through
		busy = true;
		try {
			return await withFreshToken(manager, props, note, original, input, init);
		} finally {
			busy = false;
		}
	};
}

async function withFreshToken(
	manager: TokenManager,
	props: ArcGISProps,
	note: (message: string) => void,
	original: typeof fetch,
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	{
		await manager.ensureFresh();
		props.accessToken = manager.token;
		props.expiresAt = manager.expiry;

		const request = new Request(input as RequestInfo, init);
		const contentType = request.headers.get("content-type") ?? "";
		const headerAuth = request.headers.has("X-Esri-Authorization");
		// a multipart body cannot be rebuilt; a GET is safe to repeat when its token rides in the header
		const replayable = !contentType.startsWith("multipart/") && (request.method !== "GET" || headerAuth);
		const body = replayable && request.method !== "GET" ? await request.clone().text() : null;

		const response = await original(request);
		// A call that carried no token stays tokenless: the retry must not attach this user's token to a request that
		// was deliberately anonymous (a public service), which would hand it to whatever host that call went to.
		if (!replayable || !carriesToken(request, body) || !(await isExpiredToken(response))) return response;

		note("the portal refused the token (498), signing in again and retrying");
		await manager.refresh();
		props.accessToken = manager.token;
		props.expiresAt = manager.expiry;
		return original(withToken(request, body, manager.token));
	}
}

async function isExpiredToken(response: Response): Promise<boolean> {
	// the status is not the signal: ArcGIS answers 200 (or 401, or 403 behind a proxy) with error.code 498/499 in the body
	const text = await response.clone().text();
	try {
		const payload = JSON.parse(text);
		const code = Number(payload?.error?.code);
		return code === 498 || code === 499;
	} catch {
		return false;
	}
}

/** True when the request itself carried a token, in the header, the form body or the query string. */
function carriesToken(request: Request, body: string | null): boolean {
	if (request.headers.has("X-Esri-Authorization")) return true;
	if (body !== null && new URLSearchParams(body).has("token")) return true;
	try {
		return new URL(request.url).searchParams.has("token");
	} catch {
		return false;
	}
}

function withToken(request: Request, body: string | null, token: string): Request {
	const headers = new Headers(request.headers);
	if (headers.has("X-Esri-Authorization")) {
		headers.set("X-Esri-Authorization", `Bearer ${token}`);
		return new Request(request.url, { method: request.method, headers, body: body ?? undefined });
	}
	const form = new URLSearchParams(body ?? "");
	form.set("token", token);
	return new Request(request.url, { method: request.method, headers, body: form.toString() });
}
