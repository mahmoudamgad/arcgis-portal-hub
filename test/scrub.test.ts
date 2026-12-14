/**
 * Error text carries request detail, so it is scrubbed before a client keeps it: the token this call used, any value
 * whose field name says it is a secret, bearer credentials, and JWTs. Every fixture here is invented.
 */
import { describe, expect, it } from "vitest";
import { ArcGISError, arcgisGet, arcgisRequest, scrub } from "../src/arcgis";

const FORM = "username=bob&password=S3cret-Form-Value&api_key=AKIAIOSFODNN7EXAMPLE&client_secret=cs-1234567890&f=json";

describe("scrub", () => {
	it("masks every secret field in a query string or a form body, and keeps the rest", () => {
		const out = scrub(FORM);
		expect(out).toContain("username=bob");
		expect(out).toContain("f=json");
		for (const secret of ["S3cret-Form-Value", "AKIAIOSFODNN7EXAMPLE", "cs-1234567890"]) expect(out).not.toContain(secret);
		expect(out.match(/\*\*\*/g)?.length).toBeGreaterThanOrEqual(3);
	});

	it("masks secret fields in a JSON body", () => {
		const out = scrub('{"username":"bob","password":"Json-Password-1","token":"Json-Token-1","client_secret":"Json-Cs-1"}');
		expect(out).toContain('"username":"bob"');
		for (const secret of ["Json-Password-1", "Json-Token-1", "Json-Cs-1"]) expect(out).not.toContain(secret);
	});

	it("masks bearer credentials and JWTs", () => {
		const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
		expect(scrub(`Authorization: Bearer ${jwt}`)).not.toContain(jwt);
		expect(scrub(`the portal said ${jwt} expired`)).not.toContain(jwt);
		expect(scrub("header eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghij end")).toContain("end");
	});

	it("masks the exact secret this call used, even with no field name around it", () => {
		const out = scrub("the value SUPER-SECRET-TOKEN-1 was refused", "SUPER-SECRET-TOKEN-1");
		expect(out).not.toContain("SUPER-SECRET-TOKEN-1");
		expect(out).toContain("was refused");
	});

	it("leaves ordinary prose alone", () => {
		expect(scrub("Invalid token. Sign in again.")).toBe("Invalid token. Sign in again.");
		expect(scrub("The password field is required.")).toBe("The password field is required.");
		expect(scrub("HTTP 404 from https://gis.example.com/portal/sharing/rest/search")).toBe(
			"HTTP 404 from https://gis.example.com/portal/sharing/rest/search");
	});
});

describe("errors never carry a secret to the client", () => {
	const portal = "https://gis.example.com/portal";
	const respond = (body: string, contentType = "application/json", status = 200) => (async () => new Response(body, {
		status, headers: { "content-type": contentType } })) as unknown as typeof fetch;

	it("scrubs what the portal echoed in an error detail", async () => {
		const body = JSON.stringify({ error: { code: 400, message: "Unable to generate token.",
			details: ["password=Leaked-Password-9", "client_secret=Leaked-Cs-9", "api_key=Leaked-Key-9"] } });
		const e = await arcgisRequest(`${portal}/sharing/rest/generateToken`, {}, null, respond(body))
			.catch((x: unknown) => x);
		expect(e).toBeInstanceOf(ArcGISError);
		for (const secret of ["Leaked-Password-9", "Leaked-Cs-9", "Leaked-Key-9"]) {
			expect((e as ArcGISError).message).not.toContain(secret);
		}
		expect((e as ArcGISError).message).toContain("Unable to generate token.");
	});

	it("scrubs the body excerpt of a non-JSON answer", async () => {
		const html = `<html><body>proxy error: upstream said "password": "Html-Leaked-9" and token=Html-Token-9</body></html>`;
		const e = await arcgisGet(`${portal}/sharing/rest/search`, {}, null, respond(html, "text/html", 502))
			.catch((x: unknown) => x);
		expect((e as ArcGISError).message).not.toContain("Html-Leaked-9");
		expect((e as ArcGISError).message).not.toContain("Html-Token-9");
		expect((e as ArcGISError).message).toContain("HTTP 502");
	});

	it("scrubs the token the call itself used when the portal echoes it", async () => {
		const body = JSON.stringify({ error: { code: 498, message: "Invalid token.", details: ["token=Echoed-Access-Token-1"] } });
		const e = await arcgisRequest(`${portal}/sharing/rest/community/self`, {}, "Echoed-Access-Token-1", respond(body))
			.catch((x: unknown) => x);
		expect((e as ArcGISError).message).not.toContain("Echoed-Access-Token-1");
		expect((e as ArcGISError).code).toBe("token_expired");
	});
});

describe("a confirmation preview never carries a secret (16)", () => {
	it("redacts secret fields of a preview, and leaves the rest readable", async () => {
		const { rest } = await import("../src/tools/portal_rest/handler");
		const { fakeCtx } = await import("./helpers");
		const { ctx } = fakeCtx({});
		const e = await rest(ctx, { path: "generateToken", method: "POST", confirm: false, params: {
			username: "bob", password: "Preview-Password-9", client_secret: "Preview-Cs-9", api_key: "Preview-Key-9",
			expiration: 120, nested: { refresh_token: "Preview-Rt-9", keep: "visible" } } }).catch((x: unknown) => x);
		const preview = (e as any)?.preview as Record<string, any>;
		expect(preview.params.username).toBe("bob");
		expect(preview.params.expiration).toBe(120);
		expect(preview.params.password).toBe("***");
		expect(preview.params.client_secret).toBe("***");
		expect(preview.params.api_key).toBe("***");
		expect(preview.params.nested).toEqual({ refresh_token: "***", keep: "visible" });
		expect(JSON.stringify(preview)).not.toContain("Preview-Password-9");
		expect(JSON.stringify(preview)).not.toContain("Preview-Cs-9");
		expect(JSON.stringify(preview)).not.toContain("Preview-Rt-9");
		expect(preview.url).toMatch(/\/sharing\/rest\/generateToken$/);
	});

	it("redacts secrets inside a string value too, and in arrays", async () => {
		const { redactSecrets } = await import("../src/arcgis");
		const out = redactSecrets({ url: "https://x/sharing/rest/generateToken?token=Inline-9", list: [
			{ token: "Array-Token-9" }, "password=Inline-Password-9"] });
		expect(JSON.stringify(out)).not.toContain("Inline-9");
		expect(JSON.stringify(out)).not.toContain("Array-Token-9");
		expect(JSON.stringify(out)).not.toContain("Inline-Password-9");
	});
});
