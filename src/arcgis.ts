/**
 * ArcGIS REST for a Worker: OAuth 2.0 authorization code + PKCE (S256), authenticated requests, and the host
 * allowlist that keeps a user's token from ever being sent anywhere but their portal and its services.
 *
 * Facts from Esri's REST reference (users-groups-and-items/authorize, /token):
 * - `response_type=code` + `code_challenge` (S256) works without a client secret (public client).
 * - Authorization-code access tokens live ~30 minutes; the refresh token defaults to 2 weeks
 *   (`expiration` in minutes, up to 90 days, capped by the org's maxTokenExpirationMinutes).
 * - ArcGIS often answers HTTP 200 with `{"error": {...}}`, so the body decides success, not the status.
 */

/** What the OAuth provider stores (encrypted) per grant and hands to every tool call. Never returned to clients. */
export type ArcGISProps = {
	username: string;
	fullName: string | null;
	role: string | null;
	orgId: string | null;
	orgName: string | null;
	isPortal: boolean;
	portal: string; // e.g. https://www.arcgis.com or https://gis.example.com/portal
	accessToken: string;
	refreshToken: string | null;
	expiresAt: number; // epoch ms
	/** Hosts learned to belong to this portal (owning system, federated servers, an item's own service). */
	trustedHosts?: string[];
	/**
	 * Plain http may reach the portal and its explicitly listed extra hosts (ARCGIS_ALLOW_HTTP=1): a lab or intranet
	 * portal with no TLS. Nothing else gains http - an unlisted host is refused over http exactly as over https.
	 */
	allowHttp?: boolean;
};

export type TokenResponse = {
	access_token: string;
	expires_in: number;
	refresh_token?: string;
	refresh_token_expires_in?: number;
	username?: string;
};

/** Why a request was refused before it could do anything: a sign-in problem, not a request problem. */
export type AuthKind = "sso" | "mfa" | "token_disabled";

export class ArcGISError extends Error {
	constructor(
		message: string,
		readonly code: string,
		readonly status?: number,
		readonly body?: string, // the response itself when it was not JSON (a file, a page)
		readonly auth?: AuthKind, // set when the failure is about signing in, not about the request
	) {
		super(message);
		this.name = "ArcGISError";
	}
}

export type Fetch = typeof fetch;

/**
 * The fetch every request uses when a call passes none. It is a variable rather than the global on purpose: the demo
 * deployment replaces it with one that answers from a sample dataset and refuses every other host, and a runtime that
 * makes `globalThis` read-only (a Worker does) still gets the demo's answers instead of the network's.
 */
let activeFetch: Fetch = (input, init) => fetch(input as RequestInfo | URL, init);

/** Replaces the fetch every request uses; null puts the global one back. */
export function setDefaultFetch(next: Fetch | null): void {
	activeFetch = next ?? ((input, init) => fetch(input as RequestInfo | URL, init));
}

/** How long one ArcGIS request may take before the call gives up on it (uploads get longer: they carry a file). */
export const REQUEST_TIMEOUT_MS = 30_000;
export const UPLOAD_TIMEOUT_MS = 90_000;

/**
 * Runs one fetch (and the reading of its body) under a deadline, so a service that never answers ends as a clear
 * "timeout" error instead of holding the tool call until the MCP client gives up.
 */
export async function withTimeout<T>(url: string, ms: number, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
	try {
		return await send(AbortSignal.timeout(ms));
	} catch (e) {
		if (e instanceof Error && !(e instanceof ArcGISError) && (e.name === "TimeoutError" || e.name === "AbortError")) {
			let host = "ArcGIS";
			try {
				host = new URL(url).hostname;
			} catch { /* keep the generic name */ }
			throw new ArcGISError(`${host} did not answer within ${Math.round(ms / 1000)} s. A read can simply be tried again; `
				+ "after a write, check what changed before repeating it.", "timeout", 504);
		}
		throw e;
	}
}

export function sharingUrl(portal: string): string {
	return `${portal.replace(/\/+$/, "")}/sharing/rest`;
}

// --- PKCE (RFC 7636) ---------------------------------------------------------------------------

export function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes -> a 43-character verifier (allowed alphabet: A-Z a-z 0-9 - . _ ~). */
export function randomVerifier(): string {
	return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function challengeFor(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return base64url(new Uint8Array(digest));
}

// --- OAuth endpoints ----------------------------------------------------------------------------

export function authorizeUrl(opts: {
	portal: string;
	clientId: string;
	redirectUri: string;
	state: string;
	codeChallenge: string;
	refreshTokenMinutes?: number;
}): string {
	const url = new URL(`${sharingUrl(opts.portal)}/oauth2/authorize`);
	url.searchParams.set("client_id", opts.clientId);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("redirect_uri", opts.redirectUri);
	url.searchParams.set("state", opts.state);
	url.searchParams.set("code_challenge", opts.codeChallenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("expiration", String(opts.refreshTokenMinutes ?? 20160)); // 2 weeks
	return url.href;
}

async function tokenCall(portal: string, form: Record<string, string>, fetchImpl: Fetch): Promise<TokenResponse> {
	const url = `${sharingUrl(portal)}/oauth2/token`;
	const { res, body } = await withTimeout(url, REQUEST_TIMEOUT_MS, async (signal) => {
		const res = await fetchImpl(url, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ ...form, f: "json" }).toString(),
			signal,
		});
		try {
			return { res, body: (await res.json()) as any };
		} catch (e) {
			if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw e;
			throw new ArcGISError(`Token endpoint returned HTTP ${res.status} without JSON.`, "token_error", res.status);
		}
	});
	if (body?.error || !body?.access_token) {
		const err = typeof body?.error === "object" ? body.error : body ?? {};
		const message = err.error_description || err.message || err.error || `HTTP ${res.status}`;
		const invalid = /invalid|expired|revoked/i.test(String(message)) || err.error === "invalid_grant";
		throw new ArcGISError(`ArcGIS token request failed: ${scrub(String(message))}`, invalid ? "invalid_grant" : "token_error",
			Number(err.code) || res.status);
	}
	return body as TokenResponse;
}

export function exchangeCode(
	opts: { portal: string; clientId: string; redirectUri: string; code: string; verifier: string },
	fetchImpl: Fetch = activeFetch,
): Promise<TokenResponse> {
	return tokenCall(opts.portal, {
		grant_type: "authorization_code",
		client_id: opts.clientId,
		redirect_uri: opts.redirectUri,
		code: opts.code,
		code_verifier: opts.verifier,
	}, fetchImpl);
}

export function refreshAccessToken(
	opts: { portal: string; clientId: string; refreshToken: string },
	fetchImpl: Fetch = activeFetch,
): Promise<TokenResponse> {
	return tokenCall(opts.portal, {
		grant_type: "refresh_token",
		client_id: opts.clientId,
		refresh_token: opts.refreshToken,
	}, fetchImpl);
}

// --- Authenticated requests ---------------------------------------------------------------------

function errorCode(code: number): string {
	if (code === 498 || code === 499) return "token_expired";
	if (code === 403) return "forbidden";
	if (code === 400) return "bad_request";
	if (code === 404) return "not_found";
	if (code === 429) return "rate_limited";
	return "arcgis_error";
}

/**
 * POST a REST request with `f=json`. The token goes in the BODY, never the URL (URLs end up in logs).
 * Objects/arrays in params are JSON-encoded, as the REST API expects (outStatistics, ...).
 */
export async function arcgisRequest(
	url: string,
	params: Record<string, unknown>,
	token: string | null,
	fetchImpl: Fetch = activeFetch,
): Promise<any> {
	const form = new URLSearchParams({ f: "json" });
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === "") continue;
		form.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
	}
	if (token) form.set("token", token);
	return withTimeout(url, REQUEST_TIMEOUT_MS, async (signal) => parseArcGIS(await fetchImpl(url, {
		redirect: "manual", method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: form.toString(),
		signal,
	}), url, token));
}

/** How much of a body an error carries: enough to recognise a login page or a proxy error, not the whole file. */
export const ERROR_BODY_CHARS = 500;

/** The URL an error names: origin and path, never the query (it can carry ids, filters and tokens). */
export function displayUrl(url: string): string {
	try {
		const u = new URL(url);
		return `${u.origin}${u.pathname}`;
	} catch {
		return url;
	}
}

function excerpt(text: string, limit = ERROR_BODY_CHARS): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return "(empty)";
	return clean.length > limit ? `${clean.slice(0, limit)}... (+${clean.length - limit} more chars)` : clean;
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return "";
	}
}

/** "GET https://host/path -> HTTP 404, text/html": what an error names before it says what happened. */
function where(res: Response, url: string): string {
	const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
	return `${displayUrl(url)} -> HTTP ${res.status}${contentType ? `, ${contentType}` : ""}`;
}

/**
 * An HTML answer to a REST call is a sign-in problem, not a data problem: the portal (or its proxy) answered with a
 * page, usually an identity provider's login form. `redirected` also covers a 3xx that fetch did not follow.
 */
function ssoAnswer(res: Response, url: string, contentType: string, text: string): boolean {
	const redirected = res.status >= 300 && res.status < 400;
	const html = contentType === "text/html" || /^\s*(?:<!doctype html|<html)/i.test(text);
	if (!html) return redirected;
	const elsewhere = Boolean(res.redirected) || (res.url ? hostOf(res.url) !== hostOf(url) : false);
	if (redirected || elsewhere) return true;
	// a login form served in place, the way a reverse proxy in front of the portal does it
	return /(?:sign ?in|log ?in|single sign-on|saml|username|password)/i.test(text.slice(0, 4000));
}

/** Sign-in wording the portal uses, mapped to the code a client can act on. */
function authKind(message: string): AuthKind | null {
	if (/multi-?factor|\bmfa\b|verification code|two-step|one-time (?:pass)?code|\botp\b/i.test(message)) return "mfa";
	if (/(token generation|generate ?token)[^.]{0,60}(disabled|not allowed|forbidden|not permitted)/i.test(message)
		|| /(disabled|not allowed|not permitted)[^.]{0,60}(token generation|generate ?token)/i.test(message)) return "token_disabled";
	return null;
}

async function parseArcGIS(res: Response, url: string, token?: string | null): Promise<any> {
	// a redirect is not followed: the token is only ever sent to a host that was checked first, and a 3xx would carry it
	// to wherever Location points. The caller gets the host it must allow instead.
	if (res.status >= 300 && res.status < 400) {
		const to = res.headers.get("location") ?? "(no Location)";
		throw new ArcGISError(`The portal answered with a redirect to ${displayUrl(to)} instead of data. A redirect is not `
			+ "followed, because the token would travel to the host it names. Allow that host explicitly "
			+ "(ARCGIS_EXTRA_HOSTS) if it is part of your deployment.", "redirect_refused", res.status);
	}
	const text = await res.text();
	const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
	let body: any;
	try {
		body = JSON.parse(text);
	} catch {
		const facts = `${where(res, url)}. The body starts: ${excerpt(scrub(text, token))}`;
		if (ssoAnswer(res, url, contentType, text)) {
			throw new ArcGISError(
				`The portal answered with a sign-in page instead of JSON (${facts}) - this is what an identity provider (SSO) `
				+ "does to a REST call that is not signed in. Password sign-in cannot pass an SSO page: use AUTH_MODE=token with a "
				+ "token from the portal, or AUTH_MODE=oauth, or run the server where the portal's REST API answers directly.",
				"not_json", res.status, text, "sso");
		}
		throw new ArcGISError(`Not a JSON response (${facts}).`,
			res.ok ? "not_json" : res.status === 429 ? "rate_limited" : "http_error", res.status, text);
	}
	if (body && typeof body === "object" && body.error) {
		const code = Number(body.error.code) || res.status;
		const details = Array.isArray(body.error.details) ? body.error.details.filter(Boolean).join("; ") : "";
		const message = scrub([body.error.message, details].filter(Boolean).join(" - ") || `Error ${code}`, token);
		const hint = code === 498 || code === 499 ? " Sign in again (reconnect the MCP server)." : "";
		const auth = authKind(message) ?? undefined;
		throw new ArcGISError(`${message}${hint} (${where(res, url)})`, auth ?? errorCode(code), code, undefined, auth);
	}
	return body;
}

/**
 * GET with the token in the `X-Esri-Authorization` header (never in the URL). Most REST writes require POST, but a
 * GET is not always a read: a geoprocessing task's submitJob (and execute) starts a job over GET, and the admin
 * endpoints change state through GET (start, stop, delete, refresh). portal_rest confirms an admin GET for that
 * reason, and says in its description which GETs submit work.
 */
export async function arcgisGet(url: string, params: Record<string, unknown>, token: string | null,
	fetchImpl: Fetch = activeFetch): Promise<any> {
	const u = new URL(url);
	u.searchParams.set("f", "json");
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === "") continue;
		u.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
	}
	const headers: Record<string, string> = {};
	if (token) headers["X-Esri-Authorization"] = `Bearer ${token}`;
	return withTimeout(url, REQUEST_TIMEOUT_MS, async (signal) => parseArcGIS(await fetchImpl(u.href,
		{ redirect: "manual", method: "GET", headers, signal }), url, token));
}

/** A multipart file; `field` is the form field ArcGIS expects ("file" for addItem, "attachment" for attachments). */
export type UploadFile = { name: string; content: string | Uint8Array; type: string; field?: string };

/** Multipart upload (addItem with a file). Measured: a CSV added as `text` cannot be analyzed or published. */
export async function arcgisUpload(url: string, params: Record<string, unknown>,
	file: UploadFile, token: string | null, fetchImpl: Fetch = activeFetch): Promise<any> {
	const form = new FormData();
	form.set("f", "json");
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === "") continue;
		form.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
	}
	if (token) form.set("token", token);
	form.set(file.field ?? "file", new Blob([file.content], { type: file.type }), file.name);
	return withTimeout(url, UPLOAD_TIMEOUT_MS, async (signal) => parseArcGIS(await fetchImpl(url,
		{ redirect: "manual", method: "POST", body: form, signal }), url, token));
}

/**
 * The ArcGIS Hub API (https://hub.arcgis.com/api/v3) is not ArcGIS REST: it takes and answers JSON, and reads the
 * token from the Authorization header, bare, as @esri/hub-common sends it. The status is part of the answer (404 on
 * a hostname means "free"), so it is returned rather than thrown. The caller checks the host first.
 */
export async function hubApi(url: string, method: "GET" | "POST" | "DELETE", body: unknown, token: string,
	fetchImpl: Fetch = activeFetch): Promise<{ status: number; body: any }> {
	return withTimeout(url, REQUEST_TIMEOUT_MS, async (signal) => {
		const res = await fetchImpl(url, { method, signal, headers: { Authorization: token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
			...(body === undefined ? {} : { body: JSON.stringify(body) }) });
		const text = await res.text();
		let parsed: any = null;
		try {
			parsed = text ? JSON.parse(text) : null;
		} catch { /* an empty or non-JSON body: the status says what happened */ }
		return { status: res.status, body: parsed };
	});
}

/** .../rest/services/X/FeatureServer[/N] -> .../rest/admin/services/X/FeatureServer[/N] (hosted services). */
export function adminUrl(url: string): string {
	if (!/\/rest\/services\//i.test(url)) {
		throw new ArcGISError("Schema changes need a HOSTED feature service (.../rest/services/... URL).", "not_hosted");
	}
	return url.replace(/\/rest\/services\//i, "/rest/admin/services/");
}

// --- Host allowlist -----------------------------------------------------------------------------

/**
 * True when `url` may receive the user's token: the portal's own host, ArcGIS Online's service hosts
 * (`*.arcgis.com`, only when the portal is ArcGIS Online), or an explicitly configured extra host.
 *
 * https everywhere, with the one exception the operator opts into: when the portal itself is served over plain http
 * (a lab or intranet portal, ARCGIS_ALLOW_HTTP=1), http is accepted for those same explicitly allowed hosts. An
 * unlisted host, and the ArcGIS Online wildcard, are still refused over http.
 */
export function hostAllowed(url: string, portal: string, extraHosts: string[] = [],
	options: { allowHttp?: boolean } = {}): boolean {
	let parsed: URL;
	let portalHost: string;
	try {
		parsed = new URL(url);
		portalHost = new URL(portal).hostname.toLowerCase();
	} catch {
		return false;
	}
	const http = parsed.protocol === "http:";
	if (parsed.protocol !== "https:" && !(http && options.allowHttp)) return false;
	const host = parsed.hostname.toLowerCase();
	if (host === portalHost || extraHosts.map((h) => h.toLowerCase()).includes(host)) return true;
	if (http) return false; // ArcGIS Online's service hosts are https only
	const online = portalHost === "arcgis.com" || portalHost.endsWith(".arcgis.com");
	return online && (host === "arcgis.com" || host.endsWith(".arcgis.com"));
}

/**
 * The OAuth provider's userId for a grant. It must not contain ':' - the provider builds authorization codes as
 * `userId:grantId:secret` and splits on ':' (measured: "host:user" made every code exchange fail with
 * "Invalid authorization code format").
 */
export function grantUserId(portal: string, username: string, accessKeyTag = ""): string {
	const who = `${username}@${new URL(portal).hostname}`.replace(/:/g, "_");
	// AUTH_MODE=password puts one fixed account behind an access key: tagging the id with the key's fingerprint means
	// rotating the key retires every grant that was handed out under the old one, instead of leaving them alive.
	return accessKeyTag ? `${who}#${accessKeyTag}` : who;
}

/** A short, non-reversible tag for the access key: enough to retire old grants, useless if it leaks. */
export async function accessKeyTag(accessKey: string | undefined): Promise<string> {
	if (!accessKey) return "";
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessKey));
	return [...new Uint8Array(digest)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Field names whose value is a secret, wherever one shows up: a query string, a form body, a JSON object, an error
 * detail. An error can quote the request back, and a portal can echo a rejected credential - none of that belongs in
 * a message a client keeps in its transcript.
 */
const SECRET_KEY = String.raw`(?:password|passwd|pwd|client[_-]?secret|secret|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|authorization|private[_-]?key|session[_-]?id|assertion)`;

/** True when a field name says its value is a secret (password, token, client_secret, api_key, ...). */
export function isSecretName(name: string): boolean {
	return new RegExp(`^${SECRET_KEY}$`, "i").test(String(name ?? "").trim());
}

/**
 * The same rules applied to a value instead of a string: a preview shown for confirmation goes to the client and then
 * into the model's transcript, so a POST to generateToken must not show the password it carries. Object keys that name
 * a secret become "***"; strings are scrubbed like an error message; arrays and nested objects are walked.
 */
export function redactSecrets(value: unknown, ...secrets: (string | null | undefined)[]): unknown {
	if (typeof value === "string") return scrub(value, ...secrets);
	if (Array.isArray(value)) return value.map((v) => redactSecrets(v, ...secrets));
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
			out[key] = isSecretName(key) ? "***" : redactSecrets(v, ...secrets);
		}
		return out;
	}
	return value;
}

/**
 * Remove secret values from text before it reaches a client (errors can echo request details): the token this call
 * used, any `name=value` or `"name": "value"` whose name is a secret, bearer credentials, and JWTs.
 */
export function scrub(text: string, ...secrets: (string | null | undefined)[]): string {
	let out = text;
	for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join("***");
	return out
		// password=... / client_secret=... in a query string or a form body
		.replace(new RegExp(`(${SECRET_KEY}=)[^&\\s"',}]+`, "gi"), "$1***")
		// "password": "..." in JSON (an error body, a quoted request)
		.replace(new RegExp(`("${SECRET_KEY}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi"), '$1"***"')
		// Authorization: Bearer <credential>, Basic <credential>
		.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***")
		// a JWT anywhere (ArcGIS tokens are JWTs)
		.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{5,}/g, "***");
}
