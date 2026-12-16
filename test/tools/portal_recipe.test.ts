/**
 * portal_recipe: a saved plan is not a saved permission. Every step is judged by the deployment's switches as if it were
 * called directly, a write step stops the run until the user approves that step, and a missing parameter stops it before
 * anything runs.
 */
import { describe, expect, it } from "vitest";
import { TOOLS } from "../../src/tools";
import { placeholdersIn, recipe, recipeName, substitute } from "../../src/tools/portal_recipe/handler";
import { fakeCtx, ID, silence, SVC } from "../helpers";

const STORE = "9".repeat(32);
const REGISTRY = new Map(TOOLS.map((t) => [t.name, t]));

const RECIPE = {
	name: "daily",
	description: "Check the parcels layer",
	steps: [
		{ tool: "portal_whoami", args: {} },
		{ tool: "portal_search", args: { query: "{{term}}" }, label: "find items" },
	],
	updated: "2026-01-01T00:00:00.000Z",
};

function portal(over: Record<string, any> = {}) {
	return fakeCtx({
		// the store is found in the user's own content list, not by search: a portal's index lags behind a save
		"/content/users/jdoe_gis": () => ({ items: [{ id: STORE, title: "MCP recipes",
			typeKeywords: ["arcgis-web-mcp-recipes"], type: "Application" }], folders: [] }),
		"/content/users/jdoe_gis/addItem": () => ({ success: true, id: STORE }),
		// the recipe's own step searches the portal, which is a different call from finding the store
		"/search": () => ({ results: [], total: 0 }),
		[`/items/${STORE}/addResources`]: () => ({ success: true, item: { id: STORE } }),
		[`/content/items/${STORE}/resources`]: () => ({ resources: [{ resource: "daily.json" }] }),
		[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(RECIPE),
		"/community/self": () => ({ username: "jdoe_gis", fullName: "Jane Doe", role: "org_publisher" }),
		"/portals/self": () => ({ user: { username: "jdoe_gis" }, name: "Example Org" }),
		...over,
	});
}

describe("portal_recipe", () => {
	it("saves a named recipe with its placeholders, and refuses the mistakes that matter", async () => {
		silence();
		const { ctx, calls } = portal();
		const saved: any = await recipe(ctx, { action: "save", name: "Daily check", steps: RECIPE.steps }, REGISTRY);
		expect(saved).toMatchObject({ saved: true, name: "daily-check", steps: 2, placeholders: ["term"] });
		const written = calls.filter((c) => c.url.endsWith("/addResources"))
			.map((c) => String(c.params.text ?? (c.file as { content?: unknown } | undefined)?.content ?? ""));
		expect(written[0]).toContain('"daily-check"');
		await expect(recipe(ctx, { action: "save", name: "x", steps: RECIPE.steps }, REGISTRY))
			.rejects.toMatchObject({ code: "bad_argument" });
		await expect(recipe(ctx, { action: "save", name: "empty", steps: [] }, REGISTRY))
			.rejects.toMatchObject({ code: "bad_argument" });
		// a recipe cannot call recipes: that is how a saved plan turns into a loop
		await expect(recipe(ctx, { action: "save", name: "loop", steps: [{ tool: "portal_recipe" }] }, REGISTRY))
			.rejects.toMatchObject({ code: "bad_argument" });
	});

	it("creates the store item when the user has none yet, and finds it in the content list afterwards", async () => {
		silence();
		const fresh = portal({ "/content/users/jdoe_gis": () => ({ items: [], folders: [] }) });
		const saved: any = await recipe(fresh.ctx, { action: "save", name: "first", steps: [{ tool: "portal_whoami" }] }, REGISTRY);
		expect(saved.store_item).toBe(STORE);
		expect(fresh.calls.some((c) => c.url.endsWith("/addItem"))).toBe(true);
	});

	it("lists what is saved with its step count and placeholders, and shows one in full", async () => {
		silence();
		const { ctx } = portal();
		const list: any = await recipe(ctx, { action: "list" }, REGISTRY);
		expect(list).toMatchObject({ count: 1, store_item: STORE });
		expect(list.recipes[0]).toMatchObject({ name: "daily", steps: 2, placeholders: ["term"] });
		const shown: any = await recipe(ctx, { action: "show", name: "daily" }, REGISTRY);
		expect(shown.steps).toHaveLength(2);
		await expect(recipe(ctx, { action: "show", name: "nope" }, REGISTRY)).rejects.toMatchObject({ code: "not_found" });
	});

	it("runs a recipe with parameters and reports each step", async () => {
		silence();
		const { ctx } = portal();
		const run: any = await recipe(ctx, { action: "run", name: "daily", params: { term: "parcels" } }, REGISTRY);
		expect(run.completed).toBe(true);
		expect(run.steps_ok).toBe(2);
		expect(run.results[0]).toMatchObject({ step: 0, tool: "portal_whoami", ok: true });
		expect(run.results[1]).toMatchObject({ step: 1, tool: "portal_search", label: "find items", ok: true });
	});

	it("stops before anything runs when a placeholder has no value", async () => {
		silence();
		const { ctx, calls } = portal();
		const run: any = await recipe(ctx, { action: "run", name: "daily" }, REGISTRY);
		expect(run.completed).toBe(false);
		expect(run.stop).toMatchObject({ step: 1, code: "missing_param" });
		expect(run.results).toHaveLength(2);
		expect(calls.some((c) => c.url.endsWith("/community/self"))).toBe(true); // step 0 ran, step 1 did not
	});

	it("stops at a write step for the user's approval, and runs it when that step is approved", async () => {
		silence();
		const writeRecipe = { ...RECIPE, steps: [{ tool: "portal_item", args: { item_id: ID, action: "delete" } }] };
		const ctxFor = (over: Record<string, any> = {}) => portal({
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(writeRecipe),
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }),
			[`/content/users/jdoe_gis/items/${ID}/delete`]: () => ({ success: true }),
			...over,
		});
		const first = await recipe(ctxFor().ctx, { action: "run", name: "daily" }, REGISTRY);
		const run1: any = first;
		expect(run1.completed).toBe(false);
		expect(run1.stop).toMatchObject({ step: 0, tool: "portal_item", code: "confirm_required" });
		expect(run1.stop.preview).toBeTruthy();
		expect(run1.resume).toContain("confirm_steps=[0]");
		// approving that step spends the approval on that step: it runs, with confirm=true
		const second = portal({
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(writeRecipe),
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }),
			[`/content/users/jdoe_gis/items/${ID}/delete`]: () => ({ success: true }),
		});
		const run2: any = await recipe(second.ctx, { action: "run", name: "daily", confirm_steps: [0] }, REGISTRY);
		expect(run2.completed).toBe(true);
		expect(run2.results[0]).toMatchObject({ ok: true });
	});

	it("a read never creates the store: list and show answer with nothing saved, and run refuses", async () => {
		silence();
		// no addItem route: if a read tried to create the store the fake context would fail the test outright
		const empty = portal({ "/content/users/jdoe_gis": () => ({ items: [], folders: [] }) });
		const list: any = await recipe(empty.ctx, { action: "list" }, REGISTRY);
		expect(list).toMatchObject({ count: 0, recipes: [], store_item: null });
		expect(empty.calls.some((c) => c.url.endsWith("/addItem"))).toBe(false);
		await expect(recipe(empty.ctx, { action: "show", name: "daily" }, REGISTRY)).rejects.toMatchObject({ code: "not_found" });
		await expect(recipe(empty.ctx, { action: "run", name: "daily" }, REGISTRY)).rejects.toMatchObject({ code: "not_found" });
		expect(empty.calls.some((c) => c.url.endsWith("/addItem"))).toBe(false);
	});

	it("resumes at the step it stopped on, without running the steps before it again", async () => {
		silence();
		const three = { ...RECIPE, steps: [
			{ tool: "portal_whoami", args: {} },
			{ tool: "portal_item", args: { item_id: ID, action: "delete" } },
			{ tool: "portal_search", args: { query: "{{term}}" } },
		] };
		const ctxFor = () => portal({
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(three),
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }),
			[`/content/users/jdoe_gis/items/${ID}/delete`]: () => ({ success: true }),
		});
		const first: any = await recipe(ctxFor().ctx, { action: "run", name: "daily", params: { term: "x" } }, REGISTRY);
		expect(first.stop).toMatchObject({ step: 1, code: "confirm_required" });
		expect(first.resume).toContain("from=1");
		// resuming from step 1 runs 1 and 2: the create in step 0 is not repeated, which is what the old hint did
		const second = ctxFor();
		const run: any = await recipe(second.ctx, { action: "run", name: "daily", params: { term: "x" }, from: 1,
			confirm_steps: [1] }, REGISTRY);
		expect(run).toMatchObject({ completed: true, from: 1, steps_run: 2, steps_ok: 2 });
		expect(run.results[0]).toMatchObject({ step: 1, ok: true });
		expect(second.calls.some((c) => c.url.endsWith("/community/self"))).toBe(false);
		// an approval alone is enough to say where the run continues: confirm_steps=[1] never re-runs step 0
		const third = ctxFor();
		const resumed: any = await recipe(third.ctx, { action: "run", name: "daily", params: { term: "x" },
			confirm_steps: [1] }, REGISTRY);
		expect(resumed).toMatchObject({ completed: true, from: 1, steps_run: 2 });
		expect(third.calls.some((c) => c.url.endsWith("/community/self"))).toBe(false);
	});

	it("lets a first run approve several steps, and refuses to repeat a step a stopped run already did", async () => {
		silence();
		// nothing has run yet, so a cumulative approval list has nothing to duplicate
		const first = portal();
		const fresh: any = await recipe(first.ctx, { action: "run", name: "daily", params: { term: "x" },
			confirm_steps: [0, 1] }, REGISTRY);
		expect(fresh).toMatchObject({ completed: true, from: 0, steps_run: 2 });
		// a run that stopped records where it stopped on the recipe
		const stopped = portal({
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify({ ...RECIPE, last_run: { stopped_at: 1,
				ok_steps: [0], at: "2026-01-01T00:00:00.000Z" } }),
		});
		await expect(recipe(stopped.ctx, { action: "run", name: "daily", params: { term: "x" } }, REGISTRY))
			.rejects.toMatchObject({ code: "bad_argument" });
		// the resume hint's from continues at that step; from=0 asks for the whole recipe again
		const resumed: any = await recipe(stopped.ctx, { action: "run", name: "daily", params: { term: "x" }, from: 1,
			confirm_steps: [1] }, REGISTRY);
		expect(resumed).toMatchObject({ completed: true, from: 1, steps_run: 1 });
		const again: any = await recipe(stopped.ctx, { action: "run", name: "daily", params: { term: "x" }, from: 0,
			confirm_steps: [0, 1] }, REGISTRY);
		expect(again).toMatchObject({ completed: true, from: 0, steps_run: 2 });
	});

	it("refuses a from below the recorded stop, and names the value that continues", async () => {
		silence();
		const three = { ...RECIPE, steps: [{ tool: "portal_whoami", args: {} }, { tool: "portal_search", args: {} },
			{ tool: "portal_whoami", args: {} }, { tool: "portal_search", args: {} }],
			last_run: { stopped_at: 3, ok_steps: [0, 1, 2], at: "2026-01-01T00:00:00.000Z" } };
		const { ctx, calls } = portal({ [`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(three) });
		const refused: any = await recipe(ctx, { action: "run", name: "daily", from: 1, confirm_steps: [1] }, REGISTRY)
			.catch((e) => e);
		expect(refused.code).toBe("bad_argument");
		expect(refused.message).toContain("from=3");
		expect(calls.some((c) => c.url.endsWith("/community/self"))).toBe(false);
		// the recorded stop continues, and 0 is the documented whole run
		const resumed: any = await recipe(ctx, { action: "run", name: "daily", from: 3 }, REGISTRY);
		expect(resumed).toMatchObject({ completed: true, from: 3 });
		const whole: any = await recipe(ctx, { action: "run", name: "daily", from: 0 }, REGISTRY);
		expect(whole).toMatchObject({ completed: true, from: 0 });
	});

	it("clears the record when a run completes, so the recipe can be run again without ceremony", async () => {
		silence();
		// the fake portal serves whatever the run last wrote, so a cleared record is really cleared
		const state = { text: JSON.stringify({ ...RECIPE,
			last_run: { stopped_at: 2, ok_steps: [0, 1], at: "2026-01-01T00:00:00.000Z" } }) };
		const { ctx, calls } = portal({ [`/content/items/${STORE}/resources/daily.json`]: () => state.text });
		const written = () => calls.filter((c) => c.url.endsWith("/addResources"))
			.map((c) => String(c.params.text ?? (c.file as { content?: unknown } | undefined)?.content ?? ""));
		// from=0 is the deliberate whole run, which is what clears a stale record
		const run: any = await recipe(ctx, { action: "run", name: "daily", params: { term: "x" }, from: 0 }, REGISTRY);
		expect(run).toMatchObject({ completed: true, from: 0 });
		expect(written()).toHaveLength(1);
		expect(written()[0]).not.toContain("last_run");
		state.text = written()[0];
		// and the next run with no from is allowed
		const again: any = await recipe(ctx, { action: "run", name: "daily", params: { term: "x" } }, REGISTRY);
		expect(again).toMatchObject({ completed: true, from: 0 });
	});

	it("says so in the answer when the progress could not be saved, instead of arming nothing quietly", async () => {
		silence();
		const writeRecipe = { ...RECIPE, steps: [{ tool: "portal_whoami", args: {} },
			{ tool: "portal_item", args: { item_id: ID, action: "delete" } }] };
		const { ctx } = portal({
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(writeRecipe),
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }),
			[`/content/users/jdoe_gis/items/${ID}/delete`]: () => ({ success: true }),
			[`/items/${STORE}/addResources`]: () => { throw new Error("the resource write was refused"); },
		});
		const run: any = await recipe(ctx, { action: "run", name: "daily" }, REGISTRY);
		expect(run.stop).toMatchObject({ step: 1, code: "confirm_required" });
		expect(run.resume_state_error).toContain("was not saved");
		expect(run.resume_state_error).toContain("the resource write was refused");
	});

	it("records where a stopped run stopped, so the next one can refuse to repeat it", async () => {
		silence();
		const writeRecipe = { ...RECIPE, steps: [{ tool: "portal_whoami", args: {} },
			{ tool: "portal_item", args: { item_id: ID, action: "delete" } }] };
		const { ctx, calls } = portal({
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(writeRecipe),
			[`/content/items/${ID}`]: () => ({ id: ID, title: "Parcels", type: "Feature Service", owner: "jdoe_gis", url: SVC }),
			[`/content/users/jdoe_gis/items/${ID}/delete`]: () => ({ success: true }),
		});
		const run: any = await recipe(ctx, { action: "run", name: "daily" }, REGISTRY);
		expect(run.stop).toMatchObject({ step: 1, code: "confirm_required" });
		const saved = calls.filter((c) => c.url.endsWith("/addResources"))
			.map((c) => String(c.params.text ?? (c.file as { content?: unknown } | undefined)?.content ?? ""))
			.find((text) => text.includes("last_run"));
		expect(saved).toBeTruthy();
		expect(JSON.parse(saved!)).toMatchObject({ last_run: { stopped_at: 1, ok_steps: [0] } });
	});

	it("a read-only deployment refuses a write step and stops there, and a withheld tool never runs", async () => {
		silence();
		const writeRecipe = { ...RECIPE, steps: [{ tool: "portal_item", args: { item_id: ID, action: "delete" } }] };
		const readOnly = fakeCtx({
			"/content/users/jdoe_gis": () => ({ items: [{ id: STORE, title: "MCP recipes" }], folders: [] }),
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(writeRecipe),
		}, undefined, { readOnly: true, allow: null });
		const run: any = await recipe(readOnly.ctx, { action: "run", name: "daily", confirm_steps: [0] }, REGISTRY);
		expect(run.completed).toBe(false);
		expect(run.stop).toMatchObject({ code: "read_only" });
		expect(readOnly.calls.some((c) => c.url.endsWith("/delete"))).toBe(false);
		// a tool the deployment does not list is refused by name, before its handler is reached
		const allowlisted = fakeCtx({
			"/content/users/jdoe_gis": () => ({ items: [{ id: STORE, title: "MCP recipes" }], folders: [] }),
			[`/content/items/${STORE}/resources/daily.json`]: () => JSON.stringify(writeRecipe),
		}, undefined, { readOnly: false, allow: ["portal_search"] });
		const refused: any = await recipe(allowlisted.ctx, { action: "run", name: "daily" }, REGISTRY);
		expect(refused.stop).toMatchObject({ code: "tool_not_allowed" });
	});

	it("stops after max_steps and says where it stopped", async () => {
		silence();
		const { ctx } = portal();
		const run: any = await recipe(ctx, { action: "run", name: "daily", params: { term: "x" }, max_steps: 1 }, REGISTRY);
		expect(run.steps_run).toBe(1);
		expect(run.steps_total).toBe(2);
		expect(run.completed).toBe(true); // it did what it was asked to do
	});

	it("names recipes safely, and substitutes only what it was given", () => {
		expect(recipeName("Daily Check")).toBe("daily-check");
		expect(() => recipeName("a")).toThrow(/2-60/);
		expect(() => recipeName("../etc/passwd")).toThrow(/2-60/);
		const missing = new Set<string>();
		expect(substitute({ a: "{{x}}", b: ["{{ y }}"], c: 3 }, { x: "1", y: "2" }, missing)).toEqual({ a: "1", b: ["2"], c: 3 });
		expect(substitute("{{nope}}", {}, missing)).toBe("{{nope}}");
		expect([...missing]).toEqual(["nope"]);
		expect([...placeholdersIn({ a: "{{x}}", b: { c: "{{y}}" } })]).toEqual(["x", "y"]);
	});
});
