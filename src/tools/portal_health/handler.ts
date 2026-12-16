/**
 * portal_health: the report a GIS manager hands upward. It looks at the org's content and answers the questions that
 * cost money or trust - what is public that should not be, what nobody has opened in a year, what is broken, what spends
 * credits, what is duplicated, what belongs to someone who left - and scores each area so the next quarter has a number.
 *
 * Everything it reports is measured, not guessed: a public item is checked against its service's own capabilities before
 * it is called publicly editable, a broken item is one whose URL answered with an error, and an area it could not check
 * says so instead of scoring 100.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { base, getItem } from "../shared/lookup";

export type Severity = "high" | "medium" | "low";

export type Finding = {
	item_id: string;
	title: string | null;
	type: string | null;
	owner: string | null;
	severity: Severity;
	why: string;
	evidence?: Record<string, unknown>;
};

export type Area = {
	id: string;
	name: string;
	score: number | null;
	checked: boolean;
	findings: Finding[];
	note?: string;
};

export type HealthReport = {
	generated_at: string;
	portal: string;
	scanned: number;
	overall_score: number | null;
	areas: Area[];
	summary: string;
};

export type HealthArgs = { stale_days?: number; max_items?: number; max_checks?: number; include?: string[] };

const SEARCH_PAGE = 100;
const MEMBER_PAGE = 100;
const MEMBER_CAP = 10_000;
const CREDIT_TYPES = new Set(["Geocoding Service", "Geoprocessing Service", "GeoAnalysis Service", "Geoprocessing Sample"]);

/** One page of a search, with the fields this report needs; a page that fails is an error the caller can act on. */
async function search(ctx: Ctx, q: string, num: number, start = 1): Promise<any[]> {
	const res = await ctx.request(`${base(ctx)}/search`, { q, num, start, f: "json", sortField: "modified", sortOrder: "asc" });
	if (res?.error) throw new ArcGISError(`The portal refused the search: ${res.error.message ?? JSON.stringify(res.error)}`, "search_failed");
	return Array.isArray(res?.results) ? res.results : [];
}

/** Everything in the org's content, paged, up to the cap. The report says when it stopped at the cap. */
async function scan(ctx: Ctx, maxItems: number): Promise<{ items: any[]; truncated: boolean }> {
	const items: any[] = [];
	let start = 1;
	// Scoped to the organization: an unqualified search answers with worldwide public content on ArcGIS Online (the
	// branch's own end-to-end notes say so), and a health report about this org must not score other orgs' items.
	const query = `${ctx.props.orgId ? `orgid:${ctx.props.orgId} ` : ""}-type:"Code Attachment"`;
	for (;;) {
		const page = await search(ctx, query, Math.min(SEARCH_PAGE, maxItems - items.length), start);
		items.push(...page);
		if (page.length < SEARCH_PAGE || items.length >= maxItems) break;
		start += page.length;
	}
	return { items: items.slice(0, maxItems), truncated: items.length >= maxItems };
}

/**
 * The org's members, paged to the end. The portal answers a page at a time; asking for one page of 1,000 called every
 * member past that page "no longer a member", which is a finding about a person. The cap is said out loud when reached.
 */
async function memberList(ctx: Ctx): Promise<{ usernames: Set<string>; complete: boolean }> {
	const usernames = new Set<string>();
	let start = 1;
	for (;;) {
		const page = await ctx.request(`${base(ctx)}/portals/self/users`, { f: "json", num: MEMBER_PAGE, start });
		if (page?.error) {
			throw new ArcGISError(`The portal refused the member list: ${page.error.message ?? JSON.stringify(page.error)}`,
				"members_failed");
		}
		const users: any[] = page?.users ?? [];
		for (const user of users) usernames.add(String(user.username).toLowerCase());
		if (users.length < MEMBER_PAGE) return { usernames, complete: true };
		if (usernames.size >= MEMBER_CAP) return { usernames, complete: false };
		start += users.length;
	}
}

/** A service that answers with an error object is broken; one that does not answer at all is broken too. */
async function reachable(ctx: Ctx, url: string): Promise<{ ok: boolean; reason?: string; capabilities?: string }> {
	try {
		const res = await ctx.request(url.includes("?") ? url : `${url}?f=json`);
		if (res?.error) return { ok: false, reason: String(res.error.message ?? JSON.stringify(res.error)) };
		return { ok: true, capabilities: String(res?.capabilities ?? "") };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : String(error) };
	}
}

/** 100 when nothing was found, falling towards 0 as findings pile up against the sample that was checked. */
export function scoreOf(findings: Finding[], denominator: number): number {
	if (denominator <= 0) return 100;
	const weight = findings.reduce((sum, f) => sum + (f.severity === "high" ? 3 : f.severity === "medium" ? 2 : 1), 0);
	return Math.max(0, Math.round(100 - (100 * weight) / (denominator * 3)));
}

/** A timestamp the portal may send as epoch milliseconds or as a date string; 0 when it says nothing usable. */
export function timeOf(value: unknown): number {
	if (typeof value === "number") return Number.isFinite(value) ? value : 0;
	const parsed = Date.parse(String(value ?? ""));
	return Number.isNaN(parsed) ? 0 : parsed;
}

const days = (ms: number) => Math.round(ms / 86_400_000);

export async function health(ctx: Ctx, args: HealthArgs): Promise<HealthReport> {
	const staleDays = Math.max(1, Math.min(args.stale_days ?? 365, 3650));
	const maxItems = Math.max(1, Math.min(args.max_items ?? 200, 2000));
	const maxChecks = Math.max(0, Math.min(args.max_checks ?? 10, 50));
	const only = args.include?.length ? new Set(args.include) : null;
	const want = (id: string) => !only || only.has(id);

	const { items, truncated } = await scan(ctx, maxItems);
	const now = Date.now();
	const areas: Area[] = [];

	// 1. Public items, and the ones the public can actually edit: the service's own capabilities decide, not the type.
	if (want("public")) {
		const publicItems = items.filter((i) => i.access === "public");
		const findings: Finding[] = [];
		let checks = 0;
		for (const item of publicItems) {
			if (!/Feature Service|Map Service/i.test(String(item.type ?? "")) || !item.url) {
				findings.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
					severity: "low", why: "shared with everyone; confirm it is meant to be public" });
				continue;
			}
			if (checks >= maxChecks) {
				findings.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
					severity: "medium", why: "public service, and the capability check was capped before reaching it",
					evidence: { checked: false } });
				continue;
			}
			checks++;
			const probe = await reachable(ctx, item.url);
			const editable = /Create|Update|Delete/i.test(probe.capabilities ?? "");
			findings.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
				severity: editable ? "high" : probe.ok ? "low" : "medium",
				why: editable ? "publicly shared and the service accepts Create/Update/Delete: anyone can edit it"
					: probe.ok ? "shared with everyone; read-only by its capabilities" : `public, and its service does not answer: ${probe.reason}`,
				evidence: { capabilities: probe.capabilities ?? null } });
		}
		areas.push({ id: "public", name: "Public items that should not be", checked: true, findings,
			score: scoreOf(findings, Math.max(publicItems.length, 1)) });
	}

	// 2. Stale: nobody opened it in staleDays. lastViewed is what the portal records; modified is the fallback.
	if (want("stale")) {
		const findings: Finding[] = [];
		for (const item of items) {
			const last = timeOf(item.lastViewed) || timeOf(item.modified);
			if (!last) continue;
			const idle = days(now - last);
			if (idle < staleDays) continue;
			findings.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
				severity: idle > staleDays * 2 ? "medium" : "low",
				why: `not opened in ${idle} days (${item.lastViewed ? "lastViewed" : "modified"})`,
				evidence: { idle_days: idle, last_viewed: item.lastViewed ?? null, modified: item.modified ?? null } });
		}
		areas.push({ id: "stale", name: `Items nobody opened in ${staleDays} days`, checked: true, findings,
			score: scoreOf(findings, Math.max(items.length, 1)) });
	}

	// 3. Broken: the item points at a service that answers with an error, or does not answer.
	if (want("broken")) {
		const withUrl = items.filter((i) => i.url && /Feature Service|Map Service|Geocoding Service|Geoprocessing Service/i
			.test(String(i.type ?? "")));
		const findings: Finding[] = [];
		for (const item of withUrl.slice(0, maxChecks)) {
			const probe = await reachable(ctx, item.url);
			if (!probe.ok) {
				findings.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
					severity: "high", why: `its data source does not answer: ${probe.reason}`, evidence: { url: item.url } });
			}
		}
		areas.push({ id: "broken", name: "Items whose data source is gone", checked: true, findings,
			score: scoreOf(findings, Math.max(Math.min(withUrl.length, maxChecks), 1)),
			...(withUrl.length > maxChecks ? { note: `checked the first ${maxChecks} of ${withUrl.length} service items` } : {}) });
	}

	// 4. Credits: services that spend credits per call, and the largest items, which cost storage.
	if (want("credits")) {
		const spenders = items.filter((i) => CREDIT_TYPES.has(String(i.type ?? ""))
			|| (i.typeKeywords ?? []).some((k: string) => /geoprocessing|geocoding|geoan(alysis|alytics)/i.test(k)));
		const largest = [...items].filter((i) => Number(i.size) > 0).sort((a, b) => Number(b.size) - Number(a.size)).slice(0, 5);
		const findings: Finding[] = [
			...spenders.map((item) => ({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
				severity: "medium" as Severity, why: "a service that spends credits when it is called" })),
			...largest.map((item) => ({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
				severity: "low" as Severity, why: `among the largest items: ${Math.round(Number(item.size) / 1024)} KB of storage`,
				evidence: { size_bytes: Number(item.size) } })),
		];
		areas.push({ id: "credits", name: "Items that spend credits or storage", checked: true, findings,
			score: scoreOf(findings, Math.max(spenders.length + 5, 1)) });
	}

	// 5. Duplicates: same title, same type. Two "Parcels" feature services are a question, not a certainty.
	if (want("duplicates")) {
		const groups = new Map<string, any[]>();
		for (const item of items) {
			const key = `${String(item.title ?? "").trim().toLowerCase()}|${String(item.type ?? "")}`;
			if (!key.startsWith("|")) groups.set(key, [...(groups.get(key) ?? []), item]);
		}
		const findings: Finding[] = [];
		for (const [, group] of groups) {
			if (group.length < 2) continue;
			for (const item of group) {
				findings.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
					severity: "low", why: `${group.length} items share this title and type`,
					evidence: { group: group.map((g) => g.id) } });
			}
		}
		areas.push({ id: "duplicates", name: "Duplicate titles", checked: true, findings,
			score: scoreOf(findings, Math.max(items.length, 1)) });
	}

	// 6. Owner left the org: needs the member list, which needs an administrator. Without it the area says so.
	if (want("owner_left")) {
		const listed = await memberList(ctx).catch((e: unknown) => e as Error);
		if (listed instanceof Error) {
			areas.push({ id: "owner_left", name: "Items whose owner left the org", checked: false, findings: [], score: null,
				note: "not checked: the member list needs an administrator account" });
		} else {
			const findings: Finding[] = items.filter((i) => i.owner && !listed.usernames.has(String(i.owner).toLowerCase()))
				.map((item) => ({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
					severity: "medium" as Severity, why: "its owner is not a member of this organization any more" }));
			areas.push({ id: "owner_left", name: "Items whose owner left the org", checked: true, findings,
				score: scoreOf(findings, Math.max(items.length, 1)),
				...(listed.complete ? {} : { note: `the member list was read up to ${listed.usernames.size} members` }) });
		}
	}

	const scored = areas.filter((a) => a.checked && a.score !== null);
	const overall = scored.length ? Math.round(scored.reduce((s, a) => s + (a.score ?? 0), 0) / scored.length) : null;
	const worst = [...areas].filter((a) => a.checked).sort((a, b) => (a.score ?? 100) - (b.score ?? 100))[0];
	const high = areas.flatMap((a) => a.findings).filter((f) => f.severity === "high");
	const summary = [
		`Portal health ${overall ?? "unknown"}/100 across ${scannedCount(items)} item(s)${truncated ? ` (capped at ${maxItems})` : ""}.`,
		high.length ? `${high.length} high-severity finding(s): ${high.slice(0, 3).map((f) => f.title ?? f.item_id).join(", ")}.`
			: "No high-severity findings in the areas that were checked.",
		worst ? `Weakest area: ${worst.name} (${worst.score}/100, ${worst.findings.length} finding(s)).` : "",
		areas.filter((a) => !a.checked).map((a) => `${a.name}: ${a.note}`).join(" "),
	].filter(Boolean).join(" ");
	return { generated_at: new Date().toISOString(), portal: ctx.props.portal, scanned: items.length, overall_score: overall,
		areas, summary };
}

const scannedCount = (items: any[]) => items.length;
