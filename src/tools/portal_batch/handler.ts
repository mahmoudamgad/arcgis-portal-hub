/**
 * portal_batch: several tool calls in one request, so a workflow (publish -> add a field -> map it) costs one round
 * trip through the model instead of one per step. Every call is validated and confirmed exactly as if it were called
 * on its own: a call that answers confirm_required stops the batch with its preview. `{{callN.path}}` and
 * `{{prev.path}}` reuse earlier results (paths start at the envelope: {{call0.data.items.0.id}}).
 */
import { ArcGISError } from "../../arcgis";
import { assertExposed } from "../policy";
import type { Ctx } from "../shared/context";
import { type Envelope, envelope, type ToolSpec } from "../shared/mcp";

/** The Workers free plan allows 50 subrequests per request; most tools make 1-5, and the calls share one budget. */
export const MAX_CALLS = 10;

/** Calls running at once in a parallel batch: enough to overlap the requests, few enough to stop the rest in time. */
const PARALLEL_AT_ONCE = 3;

/** The id a committed call returned, for the "what already landed" list. */
function committedId(data: any): string | null {
	return data?.item_id ?? data?.id ?? data?.items?.[0]?.id ?? data?.published_item?.id ?? null;
}

export type BatchCall = { tool: string; args?: Record<string, unknown> };
export type BatchArgs = { calls: BatchCall[]; stop_on_error?: boolean; parallel?: boolean };

const ONE = String.raw`\{\{\s*(prev|call(\d+))((?:\.[^\s.{}]+)*)\s*\}\}`;
const WHOLE = new RegExp(`^${ONE}$`);
const ANY = new RegExp(ONE, "g");

function valueAt(results: Envelope[], current: number, ref: string, index: string | undefined, path: string): unknown {
	const n = ref === "prev" ? current - 1 : Number(index);
	if (n < 0 || n >= current) {
		throw new ArcGISError(`{{${ref}${path}}} refers to a call that has not run before call ${current}.`, "bad_reference");
	}
	let cur: any = results[n];
	for (const seg of path.split(".").filter(Boolean)) {
		cur = Array.isArray(cur) && /^\d+$/.test(seg) ? cur[Number(seg)] : cur?.[seg];
		if (cur === undefined) throw new ArcGISError(`{{${ref}${path}}}: call ${n} has no '${seg}'.`, "bad_reference");
	}
	return cur;
}

/** Replace placeholders; a string that is exactly one placeholder keeps the referenced value's type. */
export function resolve(value: unknown, results: Envelope[], current: number): unknown {
	if (typeof value === "string") {
		const whole = value.match(WHOLE);
		if (whole) return valueAt(results, current, whole[1], whole[2], whole[3]);
		return value.replace(ANY, (_m, ref, index, path) => {
			const v = valueAt(results, current, ref, index, path);
			return typeof v === "string" ? v : JSON.stringify(v);
		});
	}
	if (Array.isArray(value)) return value.map((v) => resolve(v, results, current));
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, results, current)]));
	}
	return value;
}

async function runOne(ctx: Ctx, spec: ToolSpec, args: Record<string, unknown>): Promise<Envelope> {
	const parsed = spec.schema.safeParse(args);
	if (!parsed.success) {
		const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(arguments)"}: ${i.message}`).join("; ");
		return { ok: false, error: `Invalid arguments for ${spec.name}: ${issues}`, code: "bad_argument" };
	}
	return envelope(ctx.props, () => spec.handle(ctx, parsed.data));
}

export async function batch(ctx: Ctx, args: BatchArgs, tools: Map<string, ToolSpec>) {
	const calls = args.calls ?? [];
	if (!calls.length) throw new ArcGISError("calls is required: [{\"tool\": \"portal_search\", \"args\": {...}}, ...].", "bad_argument");
	if (calls.length > MAX_CALLS) {
		throw new ArcGISError(`At most ${MAX_CALLS} calls per batch (Cloudflare limits the requests one call may make).`, "too_many");
	}
	// a call to a tool this deployment does not expose is refused here, before anything runs: the registry the batch
	// was built with may hold every tool, and the policy decides which of them this deployment may reach
	// a call this deployment does not run stops the batch before anything runs: a withheld tool, or a write action of
	// a tool whose read actions are allowed here. Judged by its action, because for a mixed tool the action decides.
	for (const c of calls) {
		const t = tools.get(c.tool);
		if (t) assertExposed(t, ctx.policy, c.args);
	}
	const unknown = calls.filter((c) => !tools.has(c.tool)).map((c) => c.tool);
	if (unknown.length) {
		throw new ArcGISError(`Unknown tool(s): ${[...new Set(unknown)].join(", ")}. Batchable: ${[...tools.keys()].join(", ")}.`,
			"bad_argument");
	}
	const stop = args.stop_on_error ?? true;
	const results: Envelope[] = [];
	if (args.parallel) {
		if (ANY.test(JSON.stringify(calls))) {
			ANY.lastIndex = 0;
			throw new ArcGISError("{{callN}} placeholders need the calls to run in order: drop parallel.", "bad_argument");
		}
		// A refused call (confirm_required, or any failure with stop_on_error) halts the calls that have not started:
		// a batch the user was asked to confirm must not keep writing while the answer is pending. Calls already in
		// flight finish, and `committed` says exactly what landed.
		const out: (Envelope | null)[] = calls.map(() => null);
		let halted = false;
		let next = 0;
		const worker = async () => {
			while (!halted) {
				const i = next++;
				if (i >= calls.length) return;
				out[i] = await runOne(ctx, tools.get(calls[i].tool)!, calls[i].args ?? {})
					.catch((e) => envelope(ctx.props, async () => { throw e; }));
				if (!out[i]!.ok && stop) halted = true;
			}
		};
		await Promise.all(Array.from({ length: Math.min(PARALLEL_AT_ONCE, calls.length) }, () => worker()));
		const done = out.map((r, i) => (r === null ? null : { index: i, tool: calls[i].tool, ...r }))
			.filter((r): r is { index: number; tool: string } & Envelope => r !== null);
		const notRun = out.map((r, i) => (r === null ? i : -1)).filter((i) => i >= 0);
		return {
			calls: calls.length, completed: done.length, all_ok: done.length === calls.length && done.every((r) => r.ok),
			stopped_at: notRun.length ? notRun[0] : null,
			rollback: "per call: the calls before the failure are committed and are not undone",
			committed: done.filter((r) => r.ok).map((r) => ({ index: r.index, tool: r.tool, id: committedId(r.data) })),
			results: done,
			skipped: notRun.length ? notRun.map((i) => ({ index: i, tool: calls[i].tool })) : null,
		};
	} else {
		for (let i = 0; i < calls.length; i++) {
			let res: Envelope;
			try {
				res = await runOne(ctx, tools.get(calls[i].tool)!, resolve(calls[i].args ?? {}, results, i) as Record<string, unknown>);
			} catch (e) {
				res = await envelope(ctx.props, async () => { throw e; });
			}
			results.push(res);
			if (!res.ok && stop) break;
		}
	}
	const stoppedAt = !args.parallel && stop && results.length < calls.length ? results.length - 1 : null;
	const reported = results.map((r, i) => ({ index: i, tool: calls[i].tool, ...r }));
	return {
		calls: calls.length, completed: results.length, all_ok: results.length === calls.length && results.every((r) => r.ok),
		stopped_at: stoppedAt,
		// what already landed stays in the answer: a failure at call k does not erase the report of calls 1..k-1, and
		// rollback is per call - the calls before it are committed and are not undone by this one failing
		committed: reported.filter((r) => r.ok).map((r) => ({ index: r.index, tool: r.tool, id: committedId(r.data) })),
		results: reported,
		skipped: stoppedAt === null ? null : calls.slice(stoppedAt + 1).map((c, k) => ({ index: stoppedAt + 1 + k, tool: c.tool })),
		rollback: "per call: the calls before the failure are committed and are not undone",
	};
}
