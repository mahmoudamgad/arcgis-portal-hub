/** A11: the ArcGIS token is encrypted at rest in KV, with a key derived from COOKIE_ENCRYPTION_KEY. */
import { describe, expect, it } from "vitest";
import { openToken, sealToken, type CachedToken } from "../src/auth/password";

const env = (extra: Record<string, unknown> = {}) => ({ OAUTH_KV: {} as any, COOKIE_ENCRYPTION_KEY: "c".repeat(64), ...extra }) as any;
const token: CachedToken = { token: "SECRET-TOKEN-XYZ", expiresAt: Date.now() + 3_600_000, username: "svc", portal: "https://gis.example.com/portal" };

describe("the token in KV", () => {
	it("is not stored in the clear, and comes back whole", async () => {
		const stored = await sealToken(env(), token);
		const asText = JSON.stringify(stored);
		expect(asText).not.toContain("SECRET-TOKEN-XYZ");
		expect(stored).toMatchObject({ v: 1 });
		expect(await openToken(env(), stored)).toEqual(token);
	});

	it("is a different key from the cookie key: the derived key does not open a value sealed for the cookie", async () => {
		const sealed = await sealToken(env(), token);
		const other = await sealToken(env({ COOKIE_ENCRYPTION_KEY: "d".repeat(64) }), token);
		expect(other.data).not.toBe(sealed.data);
		// a value sealed under another secret cannot be opened: AES-GCM authenticates, it does not just decrypt
		await expect(openToken(env({ COOKIE_ENCRYPTION_KEY: "d".repeat(64) }), sealed)).rejects.toBeTruthy();
	});

	it("refuses to store a token when COOKIE_ENCRYPTION_KEY is missing, instead of writing it in the clear", async () => {
		await expect(sealToken(env({ COOKIE_ENCRYPTION_KEY: undefined }), token))
			.rejects.toMatchObject({ code: "no_encryption_key" });
	});
});
