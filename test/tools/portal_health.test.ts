/**
 * portal_health: the report has to be measured, not guessed. A public item is only called publicly editable when its
 * service says so, an area that could not be checked says so instead of scoring 100, and the score has to move with the
 * findings - a report that always reads the same is worse than none.
 */
import { describe, expect, it } from "vitest";
import { health, scoreOf } from "../../src/tools/portal_health/handler";
import { fakeCtx, silence, SVC } from "../helpers";

const OLD = new Date(Date.now() - 500 * 86_400_000).toISOString();
const FRESH = new Date(Date.now() - 3 * 86_400_000).toISOString();
const item = (over: Record<string, unknown>) => ({ access: "org", type: "Feature Service", owner: "jdoe_gis",
	modified: FRESH, lastViewed: Date.now() - 86_400_000, size: 1000, ...over });

const ITEMS = [
	item({ id: "a".repeat(32), title: "Parcels", url: SVC, lastViewed: Date.now() - 86_400_000 }),
	item({ id: "b".repeat(32), title: "Roads", url: `${SVC}/1`, access: "public", lastViewed: Date.now() - 86_400_000 }),
	item({ id: "c".repeat(32), title: "Old map", type: "Web Map", modified: OLD, lastViewed: 0 }),
	item({ id: "d".repeat(32), title: "Parcels", url: `${SVC}/2`, owner: "gone_user", lastViewed: Date.now() - 86_400_000 }),
	item({ id: "e".repeat(32), title: "Geocoder", type: "Geocoding Service", url: "https://geocode.example.com/GeocodeServer",
		lastViewed: Date.now() - 86_400_000 }),
];

function portal(over: Record<string, any> = {}) {
	return fakeCtx({
		"/search": () => ({ results: ITEMS, total: ITEMS.length }),
		[`${SVC}?f=json`]: () => ({ capabilities: "Query" }), // not public, so it is never judged for exposure
		[`${SVC}/1?f=json`]: () => ({ capabilities: "Query,Create,Update,Delete" }), // public AND editable
		"https://geocode.example.com/GeocodeServer?f=json": () => ({ capabilities: "Geocode" }),
		[`${SVC}/2?f=json`]: () => ({ error: { message: "Service not found" } }),
		"/portals/self/users": () => ({ users: [{ username: "jdoe_gis" }] }),
		...over,
	});
}

describe("portal_health", () => {
	it("separates a public read-only service from a publicly editable one, on the service's own capabilities", async () => {
		silence();
		const { ctx } = portal();
		const report = await health(ctx, { include: ["public"] });
		const area = report.areas[0];
		expect(area.id).toBe("public");
		const publicFindings = area.findings;
		// "Roads" is public and its service accepts writes: high. "Parcels" is not public at all.
		expect(publicFindings).toHaveLength(1);
		expect(publicFindings[0]).toMatchObject({ title: "Roads", severity: "high" });
		expect(publicFindings[0].why).toContain("anyone can edit it");
		expect(area.score).toBeLessThan(100);
	});

	it("counts stale items by lastViewed when the portal has it, and by modified when it does not", async () => {
		silence();
		const { ctx } = portal();
		const report = await health(ctx, { include: ["stale"], stale_days: 365 });
		const stale = report.areas[0].findings.map((f) => f.title);
		expect(stale).toEqual(["Old map"]);
		expect(report.areas[0].findings[0].why).toContain("modified");
	});

	it("reports a broken item when its service answers with an error, and says what the error was", async () => {
		silence();
		const { ctx } = portal();
		const report = await health(ctx, { include: ["broken"], max_checks: 10 });
		const broken = report.areas[0].findings;
		expect(broken.map((f) => f.title)).toEqual(["Parcels"]); // the duplicate-title item whose service is gone
		expect(broken[0]).toMatchObject({ severity: "high" });
		expect(broken[0].why).toContain("Service not found");
	});

	it("names the items that spend credits, and the largest ones, without pretending to know the bill", async () => {
		silence();
		const { ctx } = portal();
		const report = await health(ctx, { include: ["credits"] });
		const findings = report.areas[0].findings;
		expect(findings.some((f) => f.title === "Geocoder" && f.why.includes("spends credits"))).toBe(true);
		expect(findings.some((f) => f.why.includes("storage"))).toBe(true);
	});

	it("groups duplicates by title and type, and lists every member of the group", async () => {
		silence();
		const { ctx } = portal();
		const report = await health(ctx, { include: ["duplicates"] });
		const duplicates = report.areas[0].findings;
		expect(duplicates.map((f) => f.title)).toEqual(["Parcels", "Parcels"]);
		expect((duplicates[0].evidence?.group as string[]).length).toBe(2);
	});

	it("checks owners against the member list, and says plainly when it cannot", async () => {
		silence();
		const report = await health(portal().ctx, { include: ["owner_left"] });
		expect(report.areas[0].checked).toBe(true);
		expect(report.areas[0].findings.map((f) => f.owner)).toEqual(["gone_user"]);
		// without the member list (a non-administrator), the area is not scored as if it were clean
		const noAdmin = await health(portal({ "/portals/self/users": () => ({ error: { message: "forbidden" } }) }).ctx,
			{ include: ["owner_left"] });
		expect(noAdmin.areas[0].checked).toBe(false);
		expect(noAdmin.areas[0].score).toBeNull();
		expect(noAdmin.areas[0].note).toContain("administrator");
	});

	it("reads the member list to the end, so a member on a later page is not called an ex-employee", async () => {
		silence();
		// 250 members, 100 to a page: an owner on page 3 is a member
		const members = Array.from({ length: 250 }, (_, i) => ({ username: `user${i}` }));
		const { ctx, calls } = portal({
			"/search": () => ({ results: [item({ id: "f".repeat(32), title: "Later", owner: "user240" })], total: 1 }),
			"/portals/self/users": (params: Record<string, unknown>) => {
					const start = Number(params.start ?? 1);
					return { users: members.slice(start - 1, start - 1 + Number(params.num ?? 100)) };
				},
		});
		const report = await health(ctx, { include: ["owner_left"] });
		expect(report.areas[0].checked).toBe(true);
		expect(report.areas[0].findings).toEqual([]);
		expect(calls.filter((c) => c.url.endsWith("/portals/self/users"))).toHaveLength(3);
	});

	it("scopes the content scan to the organization", async () => {
		silence();
		const { ctx, calls } = portal();
		await health(ctx, { include: ["stale"] });
		const search = calls.filter((c) => c.url.endsWith("/search"));
		expect(search.length).toBeGreaterThan(0);
		expect(String(search[0].params.q)).toContain("orgid:ORG");
	});

	it("gives one report with a score per area and a summary a person can read", async () => {
		silence();
		const { ctx } = portal();
		const report = await health(ctx, { stale_days: 365 });
		expect(report.areas.map((a) => a.id)).toEqual(["public", "stale", "broken", "credits", "duplicates", "owner_left"]);
		expect(report.overall_score).toBeGreaterThanOrEqual(0);
		expect(report.overall_score).toBeLessThan(100);
		expect(report.summary).toContain("Portal health");
		expect(report.summary).toContain("Weakest area:");
		expect(report.scanned).toBe(ITEMS.length);
		// a clean portal scores 100 and says so, so the number means something
		const clean = await health(portal({ "/search": () => ({ results: [item({ id: "f".repeat(32), title: "Fine",
			url: `${SVC}/1` })] }) }).ctx, {});
		expect(clean.summary).toContain("No high-severity findings");
	});

	it("scores an area from its findings, not from the number of items it looked at", () => {
		expect(scoreOf([], 10)).toBe(100);
		const one = scoreOf([{ item_id: "x", title: null, type: null, owner: null, severity: "high", why: "" }], 10);
		expect(one).toBeLessThan(100);
		expect(one).toBe(90); // one high finding against ten checked items
		expect(scoreOf([{ item_id: "x", title: null, type: null, owner: null, severity: "high", why: "" }], 0)).toBe(100);
	});
});
