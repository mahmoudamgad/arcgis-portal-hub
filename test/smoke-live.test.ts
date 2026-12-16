/**
 * The live smoke run's two hard rules, and the report it prints. The run itself needs a real portal; these are the parts
 * that must be right before anyone points it at one: it refuses to choose a portal, and it deletes only what it created.
 */
import { describe, expect, it, vi } from "vitest";
import { cleanup, renderReport, RunItems, shapeOf, smokeTargetFromEnv } from "../src/local/smoke";

describe("the live smoke guard", () => {
	it("refuses to run without a portal named in the environment", () => {
		expect(() => smokeTargetFromEnv({ SMOKE_ALLOW_WRITES: "1", ARCGIS_USERNAME: "u", ARCGIS_PASSWORD: "p" }))
			.toThrow(/SMOKE_PORTAL is required/);
		expect(() => smokeTargetFromEnv({ SMOKE_PORTAL: "http://insecure.example.com", SMOKE_ALLOW_WRITES: "1" }))
			.toThrow(/must be an https URL/);
	});

	it("refuses to write without an explicit acknowledgement, and refuses without credentials", () => {
		expect(() => smokeTargetFromEnv({ SMOKE_PORTAL: "https://www.arcgis.com", ARCGIS_USERNAME: "u", ARCGIS_PASSWORD: "p" }))
			.toThrow(/SMOKE_ALLOW_WRITES=1 is required/);
		expect(() => smokeTargetFromEnv({ SMOKE_PORTAL: "https://www.arcgis.com", SMOKE_ALLOW_WRITES: "1" }))
			.toThrow(/ARCGIS_USERNAME and ARCGIS_PASSWORD/);
	});

	it("accepts a named https portal with credentials, and a token instead of a password", () => {
		expect(smokeTargetFromEnv({ SMOKE_PORTAL: "https://www.arcgis.com/", SMOKE_ALLOW_WRITES: "1",
			ARCGIS_USERNAME: "u", ARCGIS_PASSWORD: "p" })).toEqual({ portal: "https://www.arcgis.com", username: "u", password: "p" });
		expect(smokeTargetFromEnv({ SMOKE_PORTAL: "https://www.arcgis.com", SMOKE_ALLOW_WRITES: "1", ARCGIS_TOKEN: "T" }))
			.toEqual({ portal: "https://www.arcgis.com", username: "(token)", token: "T" });
	});
});

describe("the run's ledger", () => {
	it("records each item once, in creation order", () => {
		const items = new RunItems();
		items.add("a", "layer");
		items.add("b", "map");
		items.add("a", "layer again");
		expect(items.created.map((c) => c.id)).toEqual(["a", "b"]);
		expect(items.add(null, "nothing")).toBeNull();
	});

	it("deletes newest first, and refuses an id it did not create", async () => {
		const items = new RunItems();
		items.add("a", "layer");
		items.add("b", "map");
		const removed: string[] = [];
		const result = await cleanup(items, async (id) => {
			if (id === "b") throw new Error("403");
			removed.push(id);
		});
		expect(removed).toEqual(["a"]); // b was tried first, failed, and is reported rather than retried
		expect(result.deleted).toEqual(["a"]);
		expect(result.failed).toEqual([{ id: "b", reason: "403" }]);
		// an id the run did not create is never handed to the remover
		const spy = vi.fn(async () => {});
		const other = new RunItems();
		const refused = await cleanup({ created: [{ id: "x", kind: "not ours" }], has: () => false } as unknown as RunItems, spy);
		expect(spy).not.toHaveBeenCalled();
		expect(refused.refused).toEqual(["x"]);
		void other;
	});
});

describe("the report", () => {
	it("says what matched, what differed, what could not be checked, and what was left behind", () => {
		const items = new RunItems();
		items.add("a", "layer");
		const text = renderReport({ portal: "https://www.arcgis.com", items,
			checks: [
				{ name: "listDependentsTo", assumption: "{list: []}", observed: "{list}", verdict: "match" },
				{ name: "resources", assumption: "{resources: []}", observed: "{total, resources}", verdict: "differs" },
				{ name: "portals/self/users", assumption: "{users: []}", observed: "{error}", verdict: "unavailable" },
			],
			cleanup: { deleted: ["a"], failed: [] } });
		expect(text).toContain("OK   listDependentsTo");
		expect(text).toContain("DIFF resources");
		expect(text).toContain("N/A  portals/self/users");
		expect(text).toContain("Fix the fixtures or the code for: resources.");
		expect(text).toContain("Cleanup complete.");
		expect(text).not.toContain("CLEANUP INCOMPLETE");
	});

	it("shouts when the cleanup did not finish", () => {
		const text = renderReport({ portal: "https://www.arcgis.com", items: new RunItems(), checks: [],
			cleanup: { deleted: [], failed: [{ id: "a", reason: "403" }] } });
		expect(text).toContain("CLEANUP INCOMPLETE");
		expect(text).toContain("a (403)");
	});

	it("describes a shape compactly enough to compare with a fixture", () => {
		expect(shapeOf(null)).toBe("null");
		expect(shapeOf([])).toBe("[]");
		expect(shapeOf([{ id: 1, title: "x" }])).toBe("[1] of {id, title}");
		expect(shapeOf({ a: 1, b: 2 })).toBe("{a, b}");
		expect(shapeOf("text")).toBe("string");
	});
});
