/**
 * Username/password sign-in: AUTH_MODE=password.
 *
 * Instead of sending the user to ArcGIS's OAuth page, the Worker keeps one ArcGIS account's credentials
 * (ARCGIS_USERNAME / ARCGIS_PASSWORD, set as wrangler secrets), exchanges them for a token with
 * `POST {portal}/sharing/rest/generateToken`, stores the token in OAUTH_KV and uses it for every tool call.
 *
 * What this mode cannot do (also in README.ar.md):
 * - ArcGIS does not issue tokens to accounts that sign in through an enterprise identity provider (SAML, LDAP,
 *   OpenID Connect) or with multi-factor authentication: `generateToken` answers with an error from the portal.
 * - An administrator can switch token generation off for the organization, which stops this mode too.
 * - The account is shared: every MCP client that connects acts as that one ArcGIS user. The access key
 *   (MCP_ACCESS_KEY) is what keeps strangers out, so set a long random one.
 */
import { arcgisRequest, ArcGISError, sharingUrl } from "../arcgis";

/** Where the token lives in OAUTH_KV. One Worker = one portal account in this mode. */
export const TOKEN_KEY = "arcgis:password-token";
export const DEFAULT_EXPIRATION_MINUTES = 120;
/** Renew this long before the portal's expiry, so a call never starts with a token about to die. */
const RENEW_MARGIN_MS = 2 * 60 * 1000;

export type PasswordEnv = {
	AUTH_MODE?: string;
	ARCGIS_PORTAL_URL?: string;
	ARCGIS_USERNAME?: string;
	ARCGIS_PASSWORD?: string;
	ARCGIS_TOKEN_EXPIRATION?: string;
	MCP_ACCESS_KEY?: string;
	OAUTH_KV: KVNamespace;
};

export type CachedToken = { token: string; expiresAt: number; username: string; portal: string };

/** True when this Worker signs in with ARCGIS_USERNAME / ARCGIS_PASSWORD instead of ArcGIS OAuth. */
export function passwordMode(env: { AUTH_MODE?: string }): boolean {
	return String(env.AUTH_MODE ?? "oauth").trim().toLowerCase() === "password";
}

export function portalBase(env: { ARCGIS_PORTAL_URL?: string }): string {
	return (env.ARCGIS_PORTAL_URL || "https://www.arcgis.com").replace(/\/+$/, "");
}

/** Compare two secrets without leaking their length or content through timing. */
export async function sameSecret(given: string, expected: string): Promise<boolean> {
	const digest = async (value: string) =>
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
	const [a, b] = await Promise.all([digest(given), digest(expected)]);
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

/**
 * Exchange the configured account's credentials for a token.
 * `referer` is the Worker's own origin, which is what the portal records as the app that asked for the token.
 */
export async function generatePortalToken(
	env: PasswordEnv,
	referer: string,
	fetchImpl: typeof fetch = fetch,
): Promise<CachedToken> {
	const username = env.ARCGIS_USERNAME?.trim();
	const password = env.ARCGIS_PASSWORD;
	if (!username || !password) {
		throw new ArcGISError(
			"AUTH_MODE=password needs ARCGIS_USERNAME and ARCGIS_PASSWORD: set them with "
			+ "`npx wrangler secret put ARCGIS_USERNAME` and `npx wrangler secret put ARCGIS_PASSWORD`.",
			"missing_credentials",
		);
	}
	const portal = portalBase(env);
	const minutes = Math.max(1, Number(env.ARCGIS_TOKEN_EXPIRATION) || DEFAULT_EXPIRATION_MINUTES);
	const data = await arcgisRequest(`${sharingUrl(portal)}/generateToken`, {
		username,
		password,
		client: "referer",
		referer,
		expiration: minutes,
	}, null, fetchImpl);
	if (!data?.token) {
		throw new ArcGISError("The portal returned no token for these credentials.", "no_token");
	}
	const expiresAt = Number(data.expires) > 0 ? Number(data.expires) : Date.now() + minutes * 60_000;
	return { token: data.token, expiresAt, username, portal };
}

/** The token from KV, renewed from the account's credentials when it is missing or about to expire. */
export async function getPasswordToken(
	env: PasswordEnv,
	referer: string,
	options: { force?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<CachedToken> {
	let cached: CachedToken | null = null;
	try {
		const stored = await env.OAUTH_KV.get(TOKEN_KEY, "json");
		cached = stored ? await openToken(env, stored) : null;
	} catch {
		cached = null; // an unreadable entry is just a cache miss
	}
	if (!options.force && cached?.token && cached.expiresAt - Date.now() > RENEW_MARGIN_MS) {
		return cached;
	}
	const fresh = await generatePortalToken(env, referer, options.fetchImpl ?? fetch);
	const ttl = Math.max(60, Math.floor((fresh.expiresAt - Date.now()) / 1000));
	await env.OAUTH_KV.put(TOKEN_KEY, JSON.stringify(await sealToken(env, fresh)), { expirationTtl: ttl });
	return fresh;
}

/**
 * The KV token is encrypted at rest. The key is derived from COOKIE_ENCRYPTION_KEY with HKDF-SHA256 and the fixed info
 * string below: the same secret, but a key of its own, so the cookie key and the token key cannot stand in for each
 * other. AES-GCM authenticates as well as encrypts, so a tampered entry fails to open instead of being used.
 * Without COOKIE_ENCRYPTION_KEY there is no key: password mode refuses to store anything rather than write a token in
 * the clear (see assertTokenKey).
 */
const TOKEN_INFO = "arcgis-token-v1";

async function tokenKey(env: PasswordEnv): Promise<CryptoKey | null> {
	const secret = (env as { COOKIE_ENCRYPTION_KEY?: string }).COOKIE_ENCRYPTION_KEY;
	if (!secret) return null;
	const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
	return crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode(TOKEN_INFO) },
		base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** The KV value: the encrypted token, or (a value written before encryption) the token itself, used once. */
export async function sealToken(env: PasswordEnv, token: CachedToken): Promise<Record<string, unknown>> {
	const key = await tokenKey(env);
	if (!key) {
		throw new ArcGISError("COOKIE_ENCRYPTION_KEY is not set on this Worker, so the ArcGIS token cannot be encrypted. "
			+ "Set it with `npx wrangler secret put COOKIE_ENCRYPTION_KEY` (openssl rand -hex 32): AUTH_MODE=password will "
			+ "not store a token in the clear.", "no_encryption_key");
	}
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv },
		key, new TextEncoder().encode(JSON.stringify(token)));
	return { v: 1, iv: b64(iv), data: b64(new Uint8Array(data)) };
}

export async function openToken(env: PasswordEnv, stored: unknown): Promise<CachedToken | null> {
	const value = stored as { v?: number; iv?: string; data?: string } & Partial<CachedToken>;
	if (value?.v !== 1 || !value.iv || !value.data) return (stored as CachedToken) ?? null; // a value from before encryption
	const key = await tokenKey(env);
	if (!key) return null;
	const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(value.iv) }, key, unb64(value.data));
	return JSON.parse(new TextDecoder().decode(plain)) as CachedToken;
}

/** Forget the stored token (a refused token, or a sign-out). */
export async function forgetPasswordToken(env: PasswordEnv): Promise<void> {
	await env.OAUTH_KV.delete(TOKEN_KEY);
}

export const PASSWORD_HEADERS = {
	"Content-Type": "text/html; charset=utf-8",
	"Cache-Control": "no-store",
	"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "no-referrer",
};

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (ch) =>
		ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;");
}

/**
 * The sign-in page of password mode: one field, the access key, plus the CSRF token and the encoded OAuth request.
 * It is the whole consent step here, because the ArcGIS account is fixed and its password never leaves the Worker.
 */
export function passwordPage(options: {
	clientName: string | null;
	csrfToken: string;
	state: string;
	error?: string | null;
}): string {
	const { clientName, csrfToken, state, error } = options;
	const client = clientName
		? `<p class="client">MCP client: <strong>${escapeHtml(clientName)}</strong></p>`
		: "";
	const problem = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : "";
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · ArcGIS Web MCP</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #0f172a; color: #e2e8f0; }
  main { width: 100%; max-width: 420px; background: #111c33; border: 1px solid #22304d; border-radius: 14px;
    padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,.35); }
  h1 { margin: 0 0 6px; font-size: 20px; }
  p { margin: 0 0 14px; color: #94a3b8; font-size: 14px; }
  .client { color: #cbd5e1; }
  .error { color: #fecaca; background: #431a1a; border: 1px solid #7f1d1d; border-radius: 8px; padding: 10px 12px; }
  label { display: block; margin: 18px 0 6px; font-size: 13px; color: #cbd5e1; }
  input[type=password] { width: 100%; padding: 11px 12px; border-radius: 8px; border: 1px solid #33415c;
    background: #0b1526; color: inherit; font: inherit; }
  input[type=password]:focus { outline: 2px solid #2f80ed; outline-offset: 1px; border-color: #2f80ed; }
  button { margin-top: 18px; width: 100%; padding: 11px 14px; border: 0; border-radius: 8px; cursor: pointer;
    background: #2f80ed; color: #fff; font: inherit; font-weight: 600; }
  button:hover { background: #2a72d4; }
  small { display: block; margin-top: 16px; color: #64748b; font-size: 12px; }
</style>
</head>
<body>
<main>
  <h1>Sign in to ArcGIS Web MCP</h1>
  <p>This server signs in to the portal with one ArcGIS account. Enter the access key that was set for it
  (<code>MCP_ACCESS_KEY</code>).</p>
  ${client}
  ${problem}
  <form method="post" action="/authorize/password">
    <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <label for="access_key">Access key</label>
    <input id="access_key" name="access_key" type="password" autocomplete="current-password" required autofocus>
    <button type="submit">Continue</button>
  </form>
  <small>The key is checked here; the portal password stays in the Worker's secrets and is never sent to this page.</small>
</main>
</body>
</html>`;
}
