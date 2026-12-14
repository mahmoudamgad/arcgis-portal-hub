/** What a failed request says now: where it went, what came back, and what kind of sign-in problem it was. */
import { describe, expect, it } from "vitest";
import { ArcGISError, arcgisGet, arcgisRequest } from "../src/arcgis";

function response(opts: { status?: number; body: string; contentType?: string; url?: string; redirected?: boolean }) {
	const status = opts.status ?? 200;
	return {
		status,
		ok: status >= 200 && status < 300,
		headers: new Headers(opts.contentType ? { "content-type": opts.contentType } : {}),
		url: opts.url ?? "",
		redirected: opts.redirected ?? false,
		text: async () => opts.body,
	} as unknown as Response;
}

function fetchReturning(res: Response) {
	return (async () => res) as unknown as typeof fetch;
}

async function failureOf(run: () => Promise<unknown>): Promise<ArcGISError> {
	try {
		await run();
	} catch (e) {
		if (e instanceof ArcGISError) return e;
		throw e;
	}
	throw new Error("expected a failure");
}

const PORTAL = "https://gis.example.com/portal";

describe("HTTP failures name the request", () => {
	it("reports the URL without its query, the status, the content type and the start of the body", async () => {
		const html = `<html><body>${"x".repeat(900)}</body></html>`;
		const e = await failureOf(() => arcgisRequest(`${PORTAL}/sharing/rest/content/items/abc?token=SECRET-TOKEN-1234`,
			{ f: "json" }, null, fetchReturning(response({ status: 404, body: html, contentType: "text/html; charset=utf-8" }))));
		expect(e.status).toBe(404);
		expect(e.message).toContain("https://gis.example.com/portal/sharing/rest/content/items/abc");
		expect(e.message).not.toContain("SECRET-TOKEN-1234");
		expect(e.message).toContain("HTTP 404");
		expect(e.message).toContain("text/html");
		expect(e.message).toContain("x".repeat(100));
		expect(e.message).toContain("more chars");
		expect(e.body).toBe(html); // portal_rest still gets the whole body back
	});

	it("keeps an empty body readable", async () => {
		const e = await failureOf(() => arcgisGet(`${PORTAL}/sharing/rest/portals/self`, {},
			null, fetchReturning(response({ status: 503, body: "" }))));
		expect(e.message).toContain("(empty)");
		expect(e.code).toBe("http_error");
	});
});

describe("sign-in failures are classified", () => {
	it("calls an identity provider's login page sso, not a broken response", async () => {
		const e = await failureOf(() => arcgisRequest(`${PORTAL}/sharing/rest/community/self`, {}, "TOKEN",
			fetchReturning(response({
				status: 200,
				body: "<!DOCTYPE html><html><head><title>Sign in</title></head><body>SSO</body></html>",
				contentType: "text/html",
				url: "https://login.example.com/adfs/ls/",
				redirected: true,
			}))));
		expect(e.auth).toBe("sso");
		expect(e.code).toBe("not_json"); // portal_rest still treats a non-JSON GET as a file
		expect(e.message).toContain("identity provider");
		expect(e.message).toContain("AUTH_MODE=token");
	});

	it("classifies an MFA refusal", async () => {
		const e = await failureOf(() => arcgisRequest(`${PORTAL}/sharing/rest/generateToken`, {},
			null, fetchReturning(response({ status: 200, contentType: "application/json",
				body: JSON.stringify({ error: { code: 400, message: "Unable to generate token.", details: ["Multi-factor authentication is required."] } }) }))));
		expect(e.auth).toBe("mfa");
		expect(e.code).toBe("mfa");
		expect(e.message).toContain("Multi-factor authentication is required.");
	});

	it("classifies an organization that disabled token generation", async () => {
		const e = await failureOf(() => arcgisRequest(`${PORTAL}/sharing/rest/generateToken`, {},
			null, fetchReturning(response({ status: 200, contentType: "application/json",
				body: JSON.stringify({ error: { code: 403, message: "Token generation is disabled for this organization." } }) }))));
		expect(e.auth).toBe("token_disabled");
	});

	it("keeps 498 as token_expired with the re-sign-in hint, and never echoes the token", async () => {
		const e = await failureOf(() => arcgisRequest(`${PORTAL}/sharing/rest/community/self`, {}, "TOKEN-ABC-123456",
			fetchReturning(response({ status: 200, contentType: "application/json",
				body: JSON.stringify({ error: { code: 498, message: "Invalid token.", details: ["token=TOKEN-ABC-123456"] } }) }))));
		expect(e.code).toBe("token_expired");
		expect(e.status).toBe(498);
		expect(e.message).toContain("Sign in again");
		expect(e.message).not.toContain("TOKEN-ABC-123456");
	});

	it("leaves 403 a forbidden, without inventing a sign-in kind", async () => {
		const e = await failureOf(() => arcgisRequest(`${PORTAL}/sharing/rest/content/users/me`, {}, "TOKEN",
			fetchReturning(response({ status: 403, contentType: "application/json",
				body: JSON.stringify({ error: { code: 403, message: "You do not have permissions to access this resource." } }) }))));
		expect(e.code).toBe("forbidden");
		expect(e.auth).toBeUndefined();
	});
});
