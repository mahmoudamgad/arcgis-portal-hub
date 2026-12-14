/**
 * AUTH_MODE=password: the Worker signs in to the portal with one account's credentials (generateToken),
 * keeps the token in KV and uses it for every tool call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArcGISError, sharingUrl } from "../src/arcgis";
import { ArcGISHandler } from "../src/auth/handler";
import {
	DEFAULT_EXPIRATION_MINUTES,
	TOKEN_KEY,
	generatePortalToken,
	getPasswordToken,
	passwordMode,
	passwordPage,
	openToken,
	sameSecret,
	type PasswordEnv,
} from "../src/auth/password";

const PORTAL = "https://gis.example.com/portal";
const REFERER = "https://w.example.dev/";

function memoryKV() {
	const store = new Map<string, string>();
	const kv = {
		get: async (key: string, type?: string) => {
			const raw = store.get(key);
			if (raw === undefined) return null;
			return type === "json" ? JSON.parse(raw) : raw;
		},
		put: async (key: string, value: string) => void store.set(key, value),
		delete: async (key: string) => void store.delete(key),
	} as unknown as KVNamespace;
	return { kv, store };
}

function makeEnv(overrides: Record<string, unknown> = {}) {
	const { kv, store } = memoryKV();
	const env = {
		AUTH_MODE: "password",
		ARCGIS_PORTAL_URL: PORTAL,
		ARCGIS_USERNAME: "svc_gis",
		ARCGIS_PASSWORD: "p@ss word",
		MCP_ACCESS_KEY: "the-access-key",
		COOKIE_ENCRYPTION_KEY: "c".repeat(64),
		OAUTH_KV: kv,
		...overrides,
	} as unknown as PasswordEnv;
	return { env, store };
}

/** A fetch that records each POST body and answers from `reply`. */
function fakeFetch(reply: (body: URLSearchParams) => unknown) {
	const calls: { url: string; body: URLSearchParams }[] = [];
	const impl = (async (url: unknown, init?: RequestInit) => {
		const body = new URLSearchParams(String(init?.body ?? ""));
		calls.push({ url: String(url), body });
		return new Response(JSON.stringify(reply(body)), { headers: { "Content-Type": "application/json" } });
	}) as unknown as typeof fetch;
	return { impl, calls };
}

afterEach(() => vi.unstubAllGlobals());

describe("passwordMode", () => {
	it("is on only for AUTH_MODE=password", () => {
		expect(passwordMode({ AUTH_MODE: "password" })).toBe(true);
		expect(passwordMode({ AUTH_MODE: " Password " })).toBe(true);
		expect(passwordMode({ AUTH_MODE: "oauth" })).toBe(false);
		expect(passwordMode({})).toBe(false);
	});
});

describe("generatePortalToken", () => {
	it("posts the documented generateToken form and returns the token with its expiry", async () => {
		const expires = Date.now() + 3_600_000;
		const { impl, calls } = fakeFetch(() => ({ token: "T-1", expires, ssl: true }));
		const { env } = makeEnv();

		const token = await generatePortalToken(env, REFERER, impl);

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(`${sharingUrl(PORTAL)}/generateToken`);
		expect(Object.fromEntries(calls[0].body)).toMatchObject({
			username: "svc_gis",
			password: "p@ss word",
			client: "referer",
			referer: REFERER,
			expiration: String(DEFAULT_EXPIRATION_MINUTES),
			f: "json",
		});
		expect(token).toEqual({ token: "T-1", expiresAt: expires, username: "svc_gis", portal: PORTAL });
	});

	it("falls back to the configured lifetime when the portal sends no expires", async () => {
		const { impl } = fakeFetch(() => ({ token: "T-2" }));
		const { env } = makeEnv({ ARCGIS_TOKEN_EXPIRATION: "30" });
		const before = Date.now();

		const token = await generatePortalToken(env, REFERER, impl);

		expect(token.expiresAt).toBeGreaterThanOrEqual(before + 30 * 60_000 - 1_000);
	});

	it("says which secrets are missing", async () => {
		const { env } = makeEnv({ ARCGIS_PASSWORD: undefined });
		await expect(generatePortalToken(env, REFERER, fakeFetch(() => ({})).impl))
			.rejects.toMatchObject({ code: "missing_credentials" });
	});

	it("surfaces the portal's own refusal", async () => {
		const { impl } = fakeFetch(() => ({ error: { code: 400, message: "Unable to generate token.",
			details: ["Invalid username or password."] } }));
		const { env } = makeEnv();

		const failure = generatePortalToken(env, REFERER, impl);
		await expect(failure).rejects.toBeInstanceOf(ArcGISError);
		await expect(failure).rejects.toThrow(/Unable to generate token\. - Invalid username or password\./);
	});
});

describe("getPasswordToken", () => {
	it("keeps the token in KV and reuses it", async () => {
		const { impl, calls } = fakeFetch(() => ({ token: "T-1", expires: Date.now() + 3_600_000 }));
		const { env, store } = makeEnv();

		const first = await getPasswordToken(env, REFERER, { fetchImpl: impl });
		const second = await getPasswordToken(env, REFERER, { fetchImpl: impl });

		expect(calls).toHaveLength(1);
		expect(second.token).toBe(first.token);
		const stored = JSON.parse(store.get(TOKEN_KEY) ?? "{}");
		expect(stored).toMatchObject({ v: 1 }); // encrypted at rest, not the token in the clear
		expect(JSON.stringify(stored)).not.toContain("T-1");
		expect(await openToken(env, stored)).toMatchObject({ token: "T-1", username: "svc_gis" });
	});

	it("renews a token that is about to expire, and on demand", async () => {
		const { impl, calls } = fakeFetch(() => ({ token: "T-NEW", expires: Date.now() + 3_600_000 }));
		const { env, store } = makeEnv();

		store.set(TOKEN_KEY, JSON.stringify({ token: "OLD", expiresAt: Date.now() + 30_000, username: "svc_gis", portal: PORTAL }));
		const renewed = await getPasswordToken(env, REFERER, { fetchImpl: impl });
		expect(renewed.token).toBe("T-NEW");

		await getPasswordToken(env, REFERER, { fetchImpl: impl, force: true });
		expect(calls).toHaveLength(2);
	});

	it("treats an unreadable KV entry as a cache miss", async () => {
		const { impl, calls } = fakeFetch(() => ({ token: "T-9", expires: Date.now() + 3_600_000 }));
		const { env } = makeEnv();
		(env.OAUTH_KV as unknown as { get: unknown }).get = async () => {
			throw new Error("KV read failed");
		};

		const token = await getPasswordToken(env, REFERER, { fetchImpl: impl });
		expect(token.token).toBe("T-9");
		expect(calls).toHaveLength(1);
	});
});

describe("sameSecret", () => {
	it("compares content, not just length", async () => {
		expect(await sameSecret("abc", "abc")).toBe(true);
		expect(await sameSecret("abc", "abd")).toBe(false);
		expect(await sameSecret("abc", "abcd")).toBe(false);
		expect(await sameSecret("", "abc")).toBe(false);
	});
});

describe("the sign-in page", () => {
	it("carries the CSRF token, the state and the client name, and escapes what it shows", () => {
		const html = passwordPage({ clientName: "claudeai", csrfToken: "csrf-1", state: "st-1", error: "Bad <key>" });
		expect(html).toContain('name="csrf_token" value="csrf-1"');
		expect(html).toContain('name="state" value="st-1"');
		expect(html).toContain('name="access_key"');
		expect(html).toContain("claudeai");
		expect(html).toContain("Bad &lt;key&gt;");
		expect(html).not.toContain("Bad <key>");
	});
});

describe("/authorize in password mode", () => {
	function handlerEnv(overrides: Record<string, unknown> = {}) {
		const { env, store } = makeEnv(overrides);
		const completed: any[] = [];
		const provider = {
			parseAuthRequest: async () => ({
				responseType: "code", clientId: "client-1", redirectUri: "https://claude.ai/api/mcp/auth_callback",
				scope: [], state: "client-state",
			}),
			lookupClient: async () => ({ clientName: "claudeai" }),
			completeAuthorization: async (opts: any) => {
				completed.push(opts);
				return { redirectTo: "https://claude.ai/api/mcp/auth_callback?code=mcp-code&state=client-state" };
			},
		};
		return { env: { ...env, COOKIE_ENCRYPTION_KEY: "k", ARCGIS_CLIENT_ID: "app-id", OAUTH_PROVIDER: provider } as any,
			completed, store };
	}

	it("asks for the access key instead of redirecting to ArcGIS", async () => {
		const { env } = handlerEnv();
		const res = await ArcGISHandler.request("https://w.example.dev/authorize?client_id=client-1", {}, env);
		const html = await res.text();

		expect(res.status).toBe(200);
		expect(res.headers.get("set-cookie")).toContain("__Host-CSRF_TOKEN=");
		expect(html).toContain('name="access_key"');
		expect(html).toContain("claudeai");
		expect(html).not.toContain("/sharing/oauth2/authorize");
	});

	it("refuses a wrong key without creating a grant", async () => {
		const { env, completed } = handlerEnv();
		const state = btoa(JSON.stringify({ oauthReqInfo: { clientId: "client-1", scope: [], state: "s" } }));
		const res = await ArcGISHandler.request("https://w.example.dev/authorize/password", {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: "__Host-CSRF_TOKEN=csrf-1" },
			body: new URLSearchParams({ csrf_token: "csrf-1", state, access_key: "wrong" }).toString(),
		}, env);

		expect(res.status).toBe(401);
		expect(await res.text()).toContain("not right");
		expect(completed).toHaveLength(0);
	});

	it("signs in with the right key: generateToken, then the grant carries the token", async () => {
		const calls: { url: string; body: URLSearchParams }[] = [];
		vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
			const u = String(url);
			const body = new URLSearchParams(String(init?.body ?? ""));
			calls.push({ url: u, body });
			const payload = u.endsWith("/generateToken") ? { token: "PORTAL-TOKEN", expires: Date.now() + 3_600_000 }
				: u.endsWith("/community/self") ? { username: "svc_gis", fullName: "Service GIS", role: "org_publisher" }
					: u.endsWith("/portals/self") ? { id: "ORG", name: "Example Org", isPortal: true }
						: { error: { code: 404, message: `unexpected ${u}` } };
			return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
		});
		const { env, completed, store } = handlerEnv();
		const state = btoa(JSON.stringify({ oauthReqInfo: { clientId: "client-1", scope: [], state: "s" } }));
		const res = await ArcGISHandler.request("https://w.example.dev/authorize/password", {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: "__Host-CSRF_TOKEN=csrf-1" },
			body: new URLSearchParams({ csrf_token: "csrf-1", state, access_key: "the-access-key" }).toString(),
		}, env);
		const html = await res.text();

		expect(res.status).toBe(200);
		expect(html).toContain("Signed in as Service GIS (svc_gis) · Example Org.");
		expect(calls[0].url).toBe(`${sharingUrl(PORTAL)}/generateToken`);
		expect(calls[0].body.get("referer")).toBe("https://w.example.dev/");
		expect(completed[0].props).toMatchObject({
			username: "svc_gis", orgName: "Example Org", portal: PORTAL, accessToken: "PORTAL-TOKEN", refreshToken: null,
		});
		expect(await openToken(env, JSON.parse(store.get(TOKEN_KEY) ?? "{}"))).toMatchObject({ token: "PORTAL-TOKEN" });
	});

	it("explains when MCP_ACCESS_KEY was never set", async () => {
		const { env } = handlerEnv({ MCP_ACCESS_KEY: undefined });
		const state = btoa(JSON.stringify({ oauthReqInfo: { clientId: "client-1", scope: [], state: "s" } }));
		const res = await ArcGISHandler.request("https://w.example.dev/authorize/password", {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: "__Host-CSRF_TOKEN=csrf-1" },
			body: new URLSearchParams({ csrf_token: "csrf-1", state, access_key: "anything" }).toString(),
		}, env);

		expect(res.status).toBe(500);
		expect(await res.text()).toContain("MCP_ACCESS_KEY is not set");
	});
});
