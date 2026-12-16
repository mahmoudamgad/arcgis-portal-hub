/**
 * portal_recipe: a named sequence of tool calls, saved so it can be run again with different parameters.
 *
 * The recipes live in the portal itself - one private item the signed-in user owns, one resource per recipe - so they
 * follow the account and survive the machine. A run is not a shortcut around the rails: every step goes through the same
 * read-only switch, the same allowlist and the same audit line as a direct call, and a step that needs confirmation stops
 * the run with its preview instead of guessing. A recipe is a saved plan, never a saved permission.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import type { ToolSpec } from "../shared/mcp";
import { addResource } from "../shared/items";
import { base, requireAllowed, userPath } from "../shared/lookup";
import { audit, requireConfirm } from "../shared/safety";
import { assertExposed } from "../policy";

export const RECIPES_TITLE = "MCP recipes";
const RECIPES_KEYWORD = "arcgis-web-mcp-recipes";

export type Step = { tool: string; args?: Record<string, unknown>; label?: string };
export type Recipe = { name: string; description?: string | null; steps: Step[]; updated?: string | null;
	/** Where the last run stopped, and which steps it finished: what a resume must not repeat. */
	last_run?: { stopped_at: number; ok_steps: number[]; at: string } | null };
export type RecipeArgs = {
	action?: "list" | "show" | "save" | "run";
	name?: string;
	description?: string;
	steps?: Step[];
	params?: Record<string, unknown>;
	/** Steps (0-based) the user has approved for this run, when a step asked for confirmation. */
	confirm_steps?: number[];
	/** The step (0-based) to start from: a resumed run does not repeat the steps before it. */
	from?: number;
	max_steps?: number;
};

/** A name that is safe as a resource file name and stable enough to call by. */
export function recipeName(name: string | undefined): string {
	const clean = String(name ?? "").trim();
	if (!/^[a-z0-9][a-z0-9 _-]{1,60}$/i.test(clean)) {
		throw new ArcGISError("name must be 2-60 characters: letters, digits, spaces, - and _.", "bad_argument");
	}
	return clean.replace(/\s+/g, "-").toLowerCase();
}

/**
 * The item that holds every recipe, if the user has one. Read-only on purpose: a read action must not create it, or a
 * deployment running MCP_READ_ONLY=1 would write on `list`.
 */
export async function findRecipeStore(ctx: Ctx): Promise<string | null> {
	// The user's own content list, not search: a portal's search index lags behind a save, so searching for the item we
	// created a minute ago finds nothing and a second store would be made (that is exactly what a live run caught).
	const listing = await ctx.request(`${userPath(ctx)}`, { f: "json" }).catch(() => null);
	const folders: any[] = listing?.folders ?? [];
	const candidates: any[] = [...(listing?.items ?? [])];
	for (const folder of folders.slice(0, 25)) {
		const inside = await ctx.request(`${userPath(ctx)}/${folder.id}`, { f: "json" }).catch(() => null);
		candidates.push(...(inside?.items ?? []));
	}
	const mine = candidates.find((i: any) => String(i.title ?? "").trim() === RECIPES_TITLE
		|| (Array.isArray(i.typeKeywords) && i.typeKeywords.includes(RECIPES_KEYWORD)));
	return mine?.id ? String(mine.id) : null;
}

/** The item that holds every recipe, created the first time one is saved: only save calls this. */
export async function recipeStore(ctx: Ctx): Promise<string> {
	const existing = await findRecipeStore(ctx);
	if (existing) return existing;
	const created = await ctx.request(`${base(ctx)}/content/users/${encodeURIComponent(ctx.props.username)}/addItem`, {
		title: RECIPES_TITLE, type: "Application", typeKeywords: RECIPES_KEYWORD, access: "private",
		snippet: "Recipes saved by the ArcGIS Web MCP server: named sequences of tool calls.",
		description: "Saved by portal_recipe. Each resource is one recipe. Private: only you can see it.",
	});
	if (!created?.success || !created?.id) {
		throw new ArcGISError(`Could not create the recipe item: ${JSON.stringify(created).slice(0, 300)}`, "recipe_store_failed");
	}
	return String(created.id);
}

/** The placeholders in a value: {{name}}, and nothing else. */
export function placeholdersIn(value: unknown, out = new Set<string>()): Set<string> {
	if (typeof value === "string") {
		for (const m of value.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)) out.add(m[1]);
	} else if (Array.isArray(value)) {
		for (const one of value) placeholdersIn(one, out);
	} else if (value && typeof value === "object") {
		for (const one of Object.values(value as Record<string, unknown>)) placeholdersIn(one, out);
	}
	return out;
}

/** Substitutes {{name}} from the run's parameters, and refuses a placeholder nobody supplied. */
export function substitute(value: unknown, params: Record<string, unknown>, missing: Set<string>): unknown {
	if (typeof value === "string") {
		return value.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (whole, key: string) => {
			if (!(key in params)) {
				missing.add(key);
				return whole;
			}
			const given = params[key];
			return typeof given === "string" ? given : JSON.stringify(given);
		});
	}
	if (Array.isArray(value)) return value.map((one) => substitute(one, params, missing));
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, substitute(v, params, missing)]));
	}
	return value;
}

async function readRecipe(ctx: Ctx, storeId: string, name: string): Promise<Recipe> {
	const resource = await ctx.request(`${base(ctx)}/content/items/${storeId}/resources/${encodeURIComponent(recipeName(name))}.json`)
		.catch(() => null);
	const recipe = typeof resource === "string" ? (() => { try { return JSON.parse(resource); } catch { return null; } })() : resource;
	if (!recipe?.steps?.length) throw new ArcGISError(`No recipe named "${name}". Save it first, or list what is saved.`, "not_found");
	return recipe as Recipe;
}

async function save(ctx: Ctx, args: RecipeArgs): Promise<unknown> {
	const name = recipeName(args.name);
	const steps = args.steps ?? [];
	if (!steps.length) throw new ArcGISError("steps is required: [{tool, args}] in the order they should run.", "bad_argument");
	for (const [i, step] of steps.entries()) {
		if (!step?.tool) throw new ArcGISError(`step ${i} has no tool name.`, "bad_argument");
		if (step.tool === "portal_recipe") throw new ArcGISError(`step ${i} calls portal_recipe: a recipe cannot run recipes.`, "bad_argument");
	}
	const storeId = await recipeStore(ctx);
	const recipe: Recipe = { name, description: args.description ?? null, steps,
		updated: new Date().toISOString() };
	await addResource(ctx, storeId, `${name}.json`, JSON.stringify(recipe, null, 2), "private");
	audit(ctx.props, { tool: "portal_recipe", action: "save", target: name, ok: true, details: { steps: steps.length, store: storeId } });
	const needed = [...placeholdersIn(steps)];
	return { saved: true, name, steps: steps.length, store_item: storeId, placeholders: needed,
		next: needed.length ? `portal_recipe action=run name=${name} params={${needed.map((p) => `"${p}": ...`).join(", ")}}` : undefined };
}

async function list(ctx: Ctx, args: RecipeArgs): Promise<unknown> {
	void args;
	// a read action does not create the store: with nothing saved there is nothing to create it for, and a read-only
	// deployment must be able to list without writing
	const storeId = await findRecipeStore(ctx);
	if (!storeId) return { store_item: null, count: 0, recipes: [] };
	const res = await ctx.request(`${base(ctx)}/content/items/${storeId}/resources`, { f: "json" }).catch(() => ({ resources: [] }));
	const names: string[] = (res?.resources ?? []).map((r: any) => String(r.resource)).filter((n: string) => n.endsWith(".json"));
	const recipes: unknown[] = [];
	for (const file of names.slice(0, 50)) {
		const stored = await ctx.request(`${base(ctx)}/content/items/${storeId}/resources/${encodeURIComponent(file)}`).catch(() => null);
		const recipe = typeof stored === "string" ? (() => { try { return JSON.parse(stored); } catch { return null; } })() : stored;
		if (recipe) recipes.push({ name: recipe.name, description: recipe.description ?? null, steps: recipe.steps?.length ?? 0,
			placeholders: [...placeholdersIn(recipe.steps ?? [])], updated: recipe.updated ?? null });
	}
	return { store_item: storeId, count: recipes.length, recipes };
}

async function show(ctx: Ctx, args: RecipeArgs): Promise<unknown> {
	const storeId = await findRecipeStore(ctx);
	if (!storeId) throw new ArcGISError(`No recipe named "${args.name ?? ""}": no recipes are saved in this account yet.`,
		"not_found");
	const recipe = await readRecipe(ctx, storeId, args.name ?? "");
	return { store_item: storeId, ...recipe, placeholders: [...placeholdersIn(recipe.steps)] };
}

/**
 * One step. A step the user approved is retried once with confirm=true, which is what "individually confirmable" means:
 * the approval is for that step, it is spent on that step, and it cannot be inherited by the next one.
 */
async function runStep(ctx: Ctx, tool: ToolSpec, args: Record<string, unknown>, approved: boolean): Promise<unknown> {
	try {
		return await tool.handle(ctx, args as never);
	} catch (error) {
		if (!approved || (error as { code?: string })?.code !== "confirm_required") throw error;
		return tool.handle(ctx, { ...args, confirm: true } as never);
	}
}

/**
 * Runs a recipe. Each step is judged by the deployment's switches exactly as a direct call would be (assertExposed with
 * the substituted arguments), then run through the tool's own handler - so the confirm rail, the host allowlist and the
 * audit line are the tool's, not the recipe's. A step that asks for confirmation stops the run with its preview.
 */
async function run(ctx: Ctx, args: RecipeArgs, tools: Map<string, ToolSpec>): Promise<unknown> {
	const storeId = await findRecipeStore(ctx);
	if (!storeId) throw new ArcGISError("No recipes are saved in this account yet, so there is nothing to run. Save one first.",
		"not_found");
	const recipe = await readRecipe(ctx, storeId, args.name ?? "");
	const params = args.params ?? {};
	const approved = new Set(args.confirm_steps ?? []);
	// A run that stopped left steps that already succeeded, recorded on the recipe. Starting below them again without
	// saying so would repeat a write, so the caller says where to continue (the resume hint the answer carries) or asks
	// for a whole run with from=0. A recipe that never stopped has nothing to repeat: a first run is free to approve as
	// many steps as it likes.
	const last = recipe.last_run ?? null;
	if (args.from === undefined && last?.ok_steps?.length) {
		throw new ArcGISError(`The last run of "${recipe.name}" stopped at step ${last.stopped_at}, and step(s) `
			+ `${last.ok_steps.join(", ")} had already run. Pass from=${last.stopped_at} to continue, or from=0 to run the `
			+ "whole recipe again.", "bad_argument");
	}
	// a from below the recorded stop is caller error that silently repeats writes: steps from..stopped_at-1 already ran
	if (last && args.from !== undefined && args.from > 0 && args.from < last.stopped_at) {
		throw new ArcGISError(`from=${args.from} is below step ${last.stopped_at}, where the last run of "${recipe.name}" `
			+ `stopped: step(s) ${args.from} to ${last.stopped_at - 1} already ran. Pass from=${last.stopped_at} to continue, `
			+ "or from=0 to run the whole recipe again.", "bad_argument");
	}
	// `from` is what makes a stopped run resumable: the steps before it already ran, and running them again would repeat
	// a create or an edit rather than continue the plan. One approved step with no from is that same statement.
	const from = Math.max(0, Math.min(args.from ?? (approved.size ? Math.min(...approved) : 0), recipe.steps.length - 1));
	const remaining = recipe.steps.length - from;
	const limit = Math.max(1, Math.min(args.max_steps ?? remaining, remaining));
	const results: unknown[] = [];
	let stopped: { step: number; tool: string; code: string; preview?: unknown } | null = null;
	for (const [offset, step] of recipe.steps.slice(from, from + limit).entries()) {
		const i = from + offset;
		const tool = tools.get(step.tool);
		if (!tool) {
			results.push({ step: i, tool: step.tool, ok: false, code: "tool_not_allowed",
				error: `this deployment does not expose ${step.tool}` });
			stopped = { step: i, tool: step.tool, code: "tool_not_allowed" };
			break;
		}
		const missing = new Set<string>();
		const stepArgs = substitute(step.args ?? {}, params, missing) as Record<string, unknown>;
		if (missing.size) {
			results.push({ step: i, tool: step.tool, ok: false, code: "missing_param",
				error: `no value for ${[...missing].join(", ")}` });
			stopped = { step: i, tool: step.tool, code: "missing_param" };
			break;
		}
		try {
			assertExposed(tool, ctx.policy, stepArgs);
		} catch (error) {
			const code = error instanceof ArcGISError ? error.code : "exception";
			results.push({ step: i, tool: step.tool, ok: false, code,
				error: error instanceof Error ? error.message : String(error) });
			stopped = { step: i, tool: step.tool, code };
			break;
		}
		// a write step the user has not approved stops here: the preview is theirs to accept, and the run resumes with it
		const started = Date.now();
		try {
			const data = await runStep(ctx, tool, stepArgs, approved.has(i));
			results.push({ step: i, tool: step.tool, label: step.label ?? null, ok: true, duration_ms: Date.now() - started,
				data });
		} catch (error) {
			const code = error instanceof ArcGISError ? error.code : "exception";
			const preview = (error as { preview?: unknown })?.preview;
			const confirmable = code === "confirm_required" && !approved.has(i);
			results.push({ step: i, tool: step.tool, label: step.label ?? null, ok: false, code,
				error: error instanceof Error ? error.message : String(error), ...(preview ? { preview } : {}) });
			if (confirmable || code !== "confirm_required") {
				stopped = { step: i, tool: step.tool, code, ...(preview ? { preview } : {}) };
				break;
			}
			// approved but still asked: the tool wants a second confirmation it did not get, so the run stops and says so
			stopped = { step: i, tool: step.tool, code, ...(preview ? { preview } : {}) };
			break;
		}
	}
	const done = results.filter((r) => (r as { ok?: boolean }).ok).length;
	audit(ctx.props, { tool: "portal_recipe", action: "run", target: recipe.name, ok: !stopped,
		details: { steps_run: results.length, steps_ok: done, stopped_at: stopped?.step ?? null, store: storeId } });
	// Where it stopped is kept on the recipe, so the next run can refuse to repeat what this one already did, and a run
	// that finished clears it. A write that fails is reported rather than swallowed: a guard that silently did not arm is
	// worse than no guard, because the next run would repeat a write believing it could not.
	const progress: { ok: boolean; error?: string } = { ok: true };
	try {
		if (stopped) {
			const ok = results.filter((r) => (r as { ok?: boolean }).ok).map((r) => (r as { step: number }).step);
			await addResource(ctx, storeId, `${recipe.name}.json`,
				JSON.stringify({ ...recipe, last_run: { stopped_at: stopped.step, ok_steps: ok, at: new Date().toISOString() } },
					null, 2), "private");
		} else if (recipe.last_run) {
			const { last_run: _cleared, ...rest } = recipe;
			await addResource(ctx, storeId, `${recipe.name}.json`, JSON.stringify(rest, null, 2), "private");
		}
	} catch (error) {
		progress.ok = false;
		progress.error = error instanceof Error ? error.message : String(error);
	}
	return {
		name: recipe.name, store_item: storeId, steps_total: recipe.steps.length, from, steps_run: results.length,
		steps_ok: done, completed: !stopped, stopped_at: stopped?.step ?? null, results,
		...(stopped ? { stop: stopped,
			resume: `portal_recipe action=run name=${recipe.name} from=${stopped.step} confirm_steps=[${stopped.step}]` } : {}),
		...(progress.ok ? {} : { resume_state_error: `The run's progress was not saved (${progress.error}), so the next run `
			+ `cannot tell which steps already ran. The recipe item is ${storeId}: check it before running this again.` }),
	};
}

export async function recipe(ctx: Ctx, args: RecipeArgs, tools: Map<string, ToolSpec>): Promise<unknown> {
	const action = args.action ?? "list";
	if (action === "list") return list(ctx, args);
	if (action === "show") return show(ctx, args);
	if (action === "save") return save(ctx, args);
	return run(ctx, args, tools);
}
