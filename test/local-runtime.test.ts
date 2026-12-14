/** The local server's start-up floor: an old Node says so, and a tool call after a failed start signs in by itself. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { tokenServiceFrom } from "../src/local/auth";
import { MIN_NODE_MAJOR, nodeVersionProblem } from "../src/local/runtime";
import { makeCtx } from "../src/tools/shared/context";
import { props as baseProps } from "./helpers";

describe("nodeVersionProblem", () => {
	it("refuses an old Node with one clear line naming the floor", () => {
		const problem = nodeVersionProblem("20.11.1");
		expect(problem).toContain("Node.js 20.11.1 is too old");
		expect(problem).toContain(`Node ${MIN_NODE_MAJOR}`);
		expect(MIN_NODE_MAJOR).toBe(22);
	});

	it("accepts 22 and newer, and does not judge an unparseable version", () => {
		expect(nodeVersionProblem("22.24.0")).toBeNull();
		expect(nodeVersionProblem("24.1.0")).toBeNull();
		expect(nodeVersionProblem("unknown")).toBeNull();
	});
});

describe("tokenServiceFrom", () => {
	it("takes the token service the portal names", () => {
		expect(tokenServiceFrom({ authInfo: { tokenServicesUrl: "https://owning.example.com/arcgis/sharing/rest/generateToken/" } }))
			.toBe("https://owning.example.com/arcgis/sharing/rest/generateToken");
	});

	it("returns null when the portal names none, or names something that is not a URL", () => {
		expect(tokenServiceFrom({ authInfo: {} })).toBeNull();
		expect(tokenServiceFrom({})).toBeNull();
		expect(tokenServiceFrom({ authInfo: { tokenServicesUrl: "not a url" } })).toBeNull();
	});
});

describe("a tool call signs in before it sends", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("carries the token from a lazy sign-in on the FIRST request, not a retry", async () => {
		// the start-up sign-in failed, so the props still hold the placeholder
		const props = { ...baseProps, accessToken: "", expiresAt: 0, orgName: null, orgId: null, role: null };
		const bodies: string[] = [];
		vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
			bodies.push(String(init.body));
			return new Response(JSON.stringify({ username: "jdoe" }), { status: 200, headers: { "content-type": "application/json" } });
		});
		let signIns = 0;
		const ctx = makeCtx(props, [], 50, {
			auth: async () => {
				signIns++;
				props.accessToken = "FRESH-TOKEN-1";
				props.expiresAt = Date.now() + 1_800_000;
			},
		});
		await ctx.request("https://www.arcgis.com/sharing/rest/community/self");
		expect(signIns).toBe(1);
		expect(bodies[0]).toContain("token=FRESH-TOKEN-1");
		expect(props.accessToken).toBe("FRESH-TOKEN-1");
	});

	it("asks for a token again before the next call (so a later expiry is renewed too)", async () => {
		const props = { ...baseProps, accessToken: "", expiresAt: 0 };
		let signIns = 0;
		vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: true }), { status: 200,
			headers: { "content-type": "application/json" } }));
		const ctx = makeCtx(props, [], 50, { auth: async () => { signIns++; props.accessToken = `T${signIns}`; } });
		await ctx.request("https://www.arcgis.com/sharing/rest/community/self");
		await ctx.request("https://www.arcgis.com/sharing/rest/portals/self");
		expect(signIns).toBe(2);
	});
});
