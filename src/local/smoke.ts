/**
 * The pieces of the live smoke run that can be tested without a portal: the guard that refuses to run against anything
 * but the portal named in the environment, the ledger of what this run created, and the report that says where the real
 * portal's answers differ from the shapes the tools were built on.
 *
 * The runner itself is src/local/smoke-live.ts. Two rules hold there and are enforced here: it runs only against a portal
 * the operator named explicitly (SMOKE_PORTAL) and acknowledged writing to (SMOKE_ALLOW_WRITES=1), and it deletes only
 * the item ids in this run's ledger - never an id it found, guessed or was given.
 */
import type { Ctx } from "../tools/shared/context";

export type SmokeTarget = { portal: string; username: string; password?: string; token?: string };

/** What the run needs from the environment, or a refusal that says exactly what is missing. */
export function smokeTargetFromEnv(env: Record<string, string | undefined>): SmokeTarget {
	const portal = String(env.SMOKE_PORTAL ?? "").trim().replace(/\/+$/, "");
	if (!portal) {
		throw new Error("SMOKE_PORTAL is required: name the portal this run may touch (e.g. SMOKE_PORTAL=https://www.arcgis.com). "
			+ "The run refuses to pick a portal on its own.");
	}
	if (!/^https:\/\//i.test(portal)) throw new Error(`SMOKE_PORTAL must be an https URL (got "${portal}").`);
	if (String(env.SMOKE_ALLOW_WRITES ?? "").trim() !== "1") {
		throw new Error("SMOKE_ALLOW_WRITES=1 is required: the run creates a layer, a web map and a recipe item, then deletes "
			+ "them. Set it only when the portal is a test organization you own.");
	}
	const username = String(env.ARCGIS_USERNAME ?? "").trim();
	const password = env.ARCGIS_PASSWORD;
	const token = String(env.ARCGIS_TOKEN ?? "").trim() || undefined;
	if (token) return { portal, username: username || "(token)", token };
	if (!username || !password) {
		throw new Error("Set ARCGIS_USERNAME and ARCGIS_PASSWORD (or ARCGIS_TOKEN) for the test account: the run signs in as it.");
	}
	return { portal, username, password };
}

/** One assumption, what the portal actually answered, and what that means for the code. */
export type Check = { name: string; assumption: string; observed: string; verdict: "match" | "differs" | "unavailable";
	evidence?: unknown };

/** A compact description of a response's shape, which is what the fixtures assume and the portal has to confirm. */
export function shapeOf(value: unknown, depth = 0): string {
	if (value === null || value === undefined) return String(value);
	if (Array.isArray(value)) {
		if (!value.length) return "[]";
		const first = shapeOf(value[0], depth + 1);
		return depth > 1 ? "array" : `[${value.length}] of ${first}`;
	}
	if (typeof value === "object") {
		const keys = Object.keys(value as Record<string, unknown>);
		if (depth > 1) return "object";
		return `{${keys.slice(0, 12).join(", ")}${keys.length > 12 ? ", …" : ""}}`;
	}
	return typeof value;
}

/** Every item this run created, in the order it was created: the only ids the cleanup may delete. */
export class RunItems {
	readonly created: { id: string; kind: string }[] = [];
	add(id: string | null | undefined, kind: string): string | null {
		if (!id) return null;
		if (!this.created.some((c) => c.id === id)) this.created.push({ id, kind });
		return id;
	}
	has(id: string): boolean {
		return this.created.some((c) => c.id === id);
	}
}

/**
 * Deletes what the run created, newest first, and only that. A failed delete is reported, not retried blindly, and an id
 * the run did not create is refused - the caller's `remove` is never asked to touch it.
 */
export async function cleanup(items: RunItems, remove: (id: string) => Promise<void>):
	Promise<{ deleted: string[]; failed: { id: string; reason: string }[]; refused: string[] }> {
	const deleted: string[] = [];
	const failed: { id: string; reason: string }[] = [];
	const refused: string[] = [];
	for (const item of [...items.created].reverse()) {
		if (!items.has(item.id)) {
			refused.push(item.id);
			continue;
		}
		try {
			await remove(item.id);
			deleted.push(item.id);
		} catch (error) {
			failed.push({ id: item.id, reason: error instanceof Error ? error.message : String(error) });
		}
	}
	return { deleted, failed, refused };
}

/** Deletes one item the run created, through the portal's own endpoint. */
export function remover(ctx: Ctx, user: string): (id: string) => Promise<void> {
	return async (id: string) => {
		const res = await ctx.request(`${sharingRest(ctx)}/content/users/${encodeURIComponent(user)}/items/${id}/delete`, {});
		if (res?.success === false) throw new Error(JSON.stringify(res?.error ?? res).slice(0, 300));
	};
}

const sharingRest = (ctx: Ctx) => `${ctx.props.portal.replace(/\/+$/, "")}/sharing/rest`;

/** The report: what matched, what differed, what could not be checked, and what the run left behind. */
export function renderReport(run: { portal: string; checks: Check[]; items: RunItems;
	cleanup: { deleted: string[]; failed: { id: string; reason: string }[] } }): string {
	const line = (c: Check) => `  ${c.verdict === "match" ? "OK  " : c.verdict === "differs" ? "DIFF" : "N/A "} ${c.name}: `
		+ `assumed ${c.assumption} | observed ${c.observed}`;
	const differs = run.checks.filter((c) => c.verdict === "differs");
	const unavailable = run.checks.filter((c) => c.verdict === "unavailable");
	const out = [
		`Live smoke against ${run.portal}`,
		"",
		...run.checks.map(line),
		"",
		`${run.checks.filter((c) => c.verdict === "match").length} matched, ${differs.length} differed, ${unavailable.length} could not be checked.`,
		differs.length ? `Fix the fixtures or the code for: ${differs.map((c) => c.name).join(", ")}.` : "No shape differs.",
		unavailable.length ? `Not available on this organization: ${unavailable.map((c) => c.name).join(", ")}.` : "",
		"",
		`Created ${run.items.created.length} item(s); deleted ${run.cleanup.deleted.length}.`,
		run.cleanup.failed.length
			? `CLEANUP INCOMPLETE - delete these by hand: ${run.cleanup.failed.map((f) => `${f.id} (${f.reason})`).join("; ")}`
			: "Cleanup complete.",
	].filter((l) => l !== "");
	return out.join("\n");
}
