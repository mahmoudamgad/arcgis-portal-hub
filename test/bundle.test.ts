/**
 * The two files an air-gapped install actually handles: the bundle and its checksum. The checksum is what the operator
 * verifies before running anything, so it must match the bundle that is committed - a stale checksum would either fail
 * a good file or, worse, pass a wrong one.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the shipped bundle", () => {
	it("has a checksum that matches it, in the shape sha256sum -c reads", () => {
		const bytes = readFileSync("dist/local.mjs");
		const digest = createHash("sha256").update(bytes).digest("hex");
		const line = readFileSync("dist/local.mjs.sha256", "utf8");
		expect(line).toBe(`${digest}  local.mjs\n`);
	});

	it("is what the container runs, and the container needs no credentials of its own", () => {
		const dockerfile = readFileSync("Dockerfile", "utf8");
		expect(dockerfile).toContain("COPY --from=build /app/dist/local.mjs /app/dist/local.mjs.sha256 ./");
		expect(dockerfile).toContain('ENTRYPOINT ["node", "/app/local.mjs"]');
		// a token or a password baked into an image would be readable by anyone who can pull it
		expect(dockerfile).not.toMatch(/ENV\s+(ARCGIS_PASSWORD|ARCGIS_TOKEN|MCP_HTTP_TOKEN)/);
		expect(dockerfile).toContain("USER 10001:10001");
		expect(existsSync("dist/local.mjs")).toBe(true);
	});
});
