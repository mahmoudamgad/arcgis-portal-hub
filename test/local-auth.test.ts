/** Sign-in for the local server: the token service the portal names wins over the URL we would have built. */
import { describe, expect, it } from "vitest";
import { configFromEnv, type LocalConfig, TokenManager } from "../src/local/auth";
import { OPEN_POLICY } from "../src/tools/policy";

const cfg = (over: Partial<LocalConfig> = {}): LocalConfig => ({
	portal: "https://gis-stg.example.com/portal",
	mode: "password",
	username: "u",
	password: "p",
	referer: "http://localhost:3000",
	expiration: 120,
	oauthPort: 8765,
	allowHttp: false,
	extraHosts: [],
	structured: false,
	policy: OPEN_POLICY,
	audit: { maxBytes: 10 * 1024 * 1024, maxFiles: 5 },
	...over,
});

/** A portal whose /info names a token service on another host, the way a federated portal does. */
function fakeFetch(info: unknown, calls: string[]) {
	return (async (url: unknown, init?: RequestInit) => {
		const text = String(url);
		calls.push(text);
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status,
			headers: { "content-type": "application/json" } });
		if (text.endsWith("/sharing/rest/info")) return typeof info === "number" ? json({ error: "boom" }, info) : json(info);
		if (text.endsWith("/generateToken")) {
			const form = new URLSearchParams(String(init?.body ?? ""));
			expect(form.get("username")).toBe("u");
			return json({ token: "TOKEN-1", expires: Date.now() + 3_600_000 });
		}
		return json({});
	}) as unknown as typeof fetch;
}

describe("configuration", () => {
	it("refuses a plain-http portal unless the operator says it is a lab", () => {
		const save = { ...process.env };
		try {
			const env = process.env as Record<string, string | undefined>;
			env.ARCGIS_PORTAL_URL = "http://gis.example.com/portal";
			delete process.env.ARCGIS_ALLOW_HTTP;
			// a password or a token over http travels in the clear
			expect(() => configFromEnv()).toThrow(/must be https/);
			env.ARCGIS_ALLOW_HTTP = "1";
			expect(configFromEnv().portal).toBe("http://gis.example.com/portal");
			// the flag has to reach the host allowlist too, or the portal signs in and every call is refused
			expect(configFromEnv().allowHttp).toBe(true);
			env.ARCGIS_PORTAL_URL = "https://gis.example.com/portal";
			delete env.ARCGIS_ALLOW_HTTP;
			expect(configFromEnv().portal).toBe("https://gis.example.com/portal");
			expect(configFromEnv().allowHttp).toBe(false);
		} finally {
			process.env = save;
		}
	});
});

describe("TokenManager sign-in", () => {
	it("posts the credentials to the token service the portal names in /info", async () => {
		const calls: string[] = [];
		const manager = new TokenManager(cfg(), () => {}, fakeFetch(
			{ authInfo: { owningSystemUrl: "https://gis-web-stg.example.com/arcgis",
				tokenServicesUrl: "https://gis-web-stg.example.com/arcgis/sharing/rest/generateToken" } }, calls));
		await manager.start();
		expect(calls[0]).toBe("https://gis-stg.example.com/portal/sharing/rest/info");
		expect(calls[1]).toBe("https://gis-web-stg.example.com/arcgis/sharing/rest/generateToken");
		expect(manager.token).toBe("TOKEN-1");
	});

	it("falls back to the portal's own generateToken when /info does not answer", async () => {
		const calls: string[] = [];
		const notes: string[] = [];
		const manager = new TokenManager(cfg(), (m) => notes.push(m), fakeFetch(500, calls));
		await manager.start();
		expect(calls[1]).toBe("https://gis-stg.example.com/portal/sharing/rest/generateToken");
		expect(manager.token).toBe("TOKEN-1");
		expect(notes.join(" ")).toContain("could not read");
	});

	it("falls back when /info answers but names no token service", async () => {
		const calls: string[] = [];
		const manager = new TokenManager(cfg(), () => {}, fakeFetch({ authInfo: {} }, calls));
		await manager.start();
		expect(calls[1]).toBe("https://gis-stg.example.com/portal/sharing/rest/generateToken");
	});

	it("reads /info once and reuses the token service for later renewals", async () => {
		const calls: string[] = [];
		const manager = new TokenManager(cfg(), () => {}, fakeFetch(
			{ authInfo: { tokenServicesUrl: "https://gis-web-stg.example.com/arcgis/sharing/rest/generateToken" } }, calls));
		await manager.start();
		await manager.refresh();
		expect(calls.filter((c) => c.endsWith("/info"))).toHaveLength(1);
		expect(calls.filter((c) => c.endsWith("/generateToken"))).toHaveLength(2);
	});
});
