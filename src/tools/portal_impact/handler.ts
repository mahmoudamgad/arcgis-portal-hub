/**
 * portal_impact: what breaks if this item, service layer or field changes.
 *
 * The answer comes from two kinds of evidence, both recorded on every reference so the reader can check it: the portal's
 * own dependency records (content/items/{id}/dependencies and listDependentsTo), and the JSON of the items that depend on
 * the target, walked to the exact path that names it (operationalLayers[0].url, itemId, popupInfo.fieldInfos[3].fieldName).
 * A dependency record alone says "something relates to this"; the JSON path says how, which is what decides whether the
 * change breaks the item or only dents it.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { base, getItem, requireAllowed, requireId } from "../shared/lookup";

export type Severity = "will_break" | "will_degrade" | "informational";

export type Reference = {
	item_id: string | null;
	title: string | null;
	type: string | null;
	owner: string | null;
	/** Where the reference was found: a JSON path in the item's data, or null for a dependency record. */
	path: string | null;
	severity: Severity;
	/** What happens to this item if the target changes. */
	why: string;
};

export type ImpactReport = {
	target: { kind: "item" | "layer" | "field"; item_id: string | null; service_url: string | null; layer_id: number | null;
		field: string | null; title: string | null };
	references: Reference[];
	counts: Record<Severity, number>;
	summary: string;
	checked: { dependents: number; scanned: number; truncated: boolean; failed: number };
};

export type ImpactArgs = { item_id?: string; layer_url?: string; field?: string; max_items?: number; max_depth?: number };

/** The service part of a layer URL, the layer id, and nothing else: query strings and trailing slashes are noise. */
export function parseLayerUrl(url: string): { service: string; layerId: number | null } {
	const clean = String(url ?? "").trim().replace(/[?#].*$/, "").replace(/\/+$/, "");
	const match = /^(.*\/(?:FeatureServer|MapServer))(?:\/(\d+))?$/i.exec(clean);
	if (!match) throw new ArcGISError(`'${url}' is not a feature or map service URL (…/FeatureServer or …/FeatureServer/0).`,
		"bad_argument");
	return { service: match[1], layerId: match[2] === undefined ? null : Number(match[2]) };
}

/** The item that owns a service URL, if the portal has one: the backup and the change record live on it. */
export async function serviceItem(ctx: Ctx, serviceUrl: string): Promise<any | null> {
	const res = await ctx.request(`${base(ctx)}/search`, { q: `url:"${serviceUrl}"`, num: 5, f: "json" }).catch(() => null);
	const hit = (res?.results ?? []).find((r: any) => String(r.url ?? "").replace(/\/+$/, "").toLowerCase()
		=== serviceUrl.replace(/\/+$/, "").toLowerCase());
	return hit ?? null;
}

const FIELD_BREAKS = new Set(["definitionexpression", "orderbyfields", "where", "querydefinitions"]);
const FIELD_DENTS = new Set(["fieldname", "field", "fields", "name", "label", "expression", "onstatisticfield",
	"statisticfield", "sourcefield", "targetfield", "fieldsname"]);

/**
 * How bad a reference is, decided from where it sits rather than from what the item is: a layer URL under
 * operationalLayers is what a map draws, so changing it breaks the map; the same URL in a config blob is a dent.
 */
function judge(path: string, key: string, kind: "item" | "service" | "layer" | "field"): { severity: Severity; why: string } {
	const lowerKey = key.toLowerCase();
	const lowerPath = path.toLowerCase();
	if (kind === "field") {
		if (FIELD_BREAKS.has(lowerKey)) {
			return { severity: "will_break", why: `the field is used in ${key}, so the query itself fails once it changes` };
		}
		if (FIELD_DENTS.has(lowerKey)) {
			return { severity: "will_degrade", why: `${key} refers to the field: the layer still draws, that part stops working` };
		}
		return { severity: "will_degrade", why: `the field name appears at ${path}: whatever reads it stops working` };
	}
	const drawing = /operational?layers|\.layers|\.tables|basemaps|layers\[/.test(lowerPath);
	if (drawing && (lowerKey === "url" || lowerKey === "itemid")) {
		return { severity: "will_break", why: "this is a layer the item draws: if the target changes or goes, the item breaks" };
	}
	if (["itemid", "appitemid", "webmap", "webmapid", "webmap_id", "sourceitemid", "sourceitem", "item_id", "mapid"]
		.includes(lowerKey)) {
		return { severity: "will_break", why: `the item is built on the target (${key}): it cannot resolve it any more` };
	}
	if (lowerKey === "url" || lowerKey.endsWith("url")) {
		return { severity: "will_degrade", why: `a URL at ${path} points at the target: the part that uses it stops working` };
	}
	return { severity: "informational", why: `the target is mentioned at ${path}` };
}

/** Every place in a document where a needle appears, with the path that leads to it. */
export function findReferences(document: unknown, needles: { kind: "item" | "service" | "layer" | "field"; text: string }[],
	maxDepth = 30): { path: string; key: string; kind: "item" | "service" | "layer" | "field" }[] {
	const found: { path: string; key: string; kind: "item" | "service" | "layer" | "field" }[] = [];
	const walk = (value: unknown, path: string, key: string, depth: number): void => {
		if (depth > maxDepth) return;
		if (typeof value === "string") {
			const lower = value.toLowerCase();
			for (const needle of needles) {
				const hit = needle.kind === "field" ? new RegExp(`(^|[^a-z0-9_])${needle.text.toLowerCase()}([^a-z0-9_]|$)`)
					: undefined;
				const matches = needle.text ? (hit ? hit.test(lower) : lower.includes(needle.text.toLowerCase())) : false;
				if (matches) found.push({ path: path || "(root)", key, kind: needle.kind });
			}
			return;
		}
		if (Array.isArray(value)) {
			value.forEach((one, i) => walk(one, `${path}[${i}]`, key, depth + 1));
			return;
		}
		if (value && typeof value === "object") {
			for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, path ? `${path}.${k}` : k, k, depth + 1);
		}
	};
	walk(document, "", "", 0);
	return found;
}

/** What a field question is about: a field name is only evidence inside the entry that names this layer. */
export type FieldTarget = { serviceUrl: string | null; layerId: number | null; itemId: string | null };

/** The keys that name an item, which is how a document points at one without a service URL. */
const ENTRY_KEYS = ["itemId", "appItemId", "sourceItemId", "webmap", "webmapId", "item_id", "mapId"];

const normalUrl = (url: string) => url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "");

/**
 * Whether an object names a layer or an item, and whether the one it names is the target: null when it names neither.
 * This is what scopes a field match. A map that draws five layers names the same field in each of them, so matching the
 * bare field name anywhere in the document reported the field on the wrong layer - a will_break that is not one, which
 * is exactly what teaches a caller to pass force=true.
 */
export function entryOf(node: Record<string, unknown>, target: FieldTarget): boolean | null {
	const raw = typeof node.url === "string" ? normalUrl(node.url) : null;
	const url = raw && /\/(?:FeatureServer|MapServer)(?:\/\d+)?$/i.test(raw) ? raw : null;
	const ids = ENTRY_KEYS.map((k) => node[k]).filter((v): v is string => typeof v === "string");
	if (!url && !ids.length) return null;
	if (url && target.serviceUrl) {
		const service = normalUrl(target.serviceUrl).toLowerCase();
		const here = url.toLowerCase();
		if (here === service) {
			// a service-level entry: the layer it names decides, and an entry that names no layer covers them all
			const named = node.layerId ?? node.layerIndex;
			if (target.layerId === null || named === undefined) return true;
			return Number(named) === target.layerId;
		}
		if (here.startsWith(`${service}/`)) {
			return target.layerId === null || Number(here.slice(service.length + 1)) === target.layerId;
		}
		return false; // a URL to another service: that entry is about something else
	}
	if (target.itemId && ids.some((id) => id.toLowerCase() === target.itemId?.toLowerCase())) return true;
	return url ? false : null;
}

/**
 * The places a field name appears INSIDE the entry that names the target layer. A document-level mention (a map's search
 * fields, a popup that sits beside the layer list) still counts when the key it sits under names a field; a mention in
 * prose does not; and a mention inside another layer's entry never does.
 */
export function findFieldReferences(document: unknown, field: string, target: FieldTarget, maxDepth = 30):
	{ path: string; key: string; kind: "field" }[] {
	const found: { path: string; key: string; kind: "field" }[] = [];
	const safe = field.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const needle = new RegExp(`(^|[^a-z0-9_])${safe.toLowerCase()}([^a-z0-9_]|$)`);
	const walk = (value: unknown, path: string, key: string, depth: number, entry: boolean | null): void => {
		if (depth > maxDepth) return;
		if (typeof value === "string") {
			if (entry === false || !needle.test(value.toLowerCase())) return;
			const names = FIELD_BREAKS.has(key.toLowerCase()) || FIELD_DENTS.has(key.toLowerCase());
			if (entry === true || names) found.push({ path: path || "(root)", key, kind: "field" });
			return;
		}
		if (Array.isArray(value)) {
			value.forEach((one, i) => walk(one, `${path}[${i}]`, key, depth + 1, entry));
			return;
		}
		if (value && typeof value === "object") {
			const here = entryOf(value as Record<string, unknown>, target);
			const inside = here === null ? entry : here;
			for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
				walk(v, path ? `${path}.${k}` : k, k, depth + 1, inside);
			}
		}
	};
	walk(document, "", "", 0, null);
	return found;
}

/** The dependents the portal records, and the item card for each: the portal's own answer to "what uses this". */
async function dependents(ctx: Ctx, itemId: string): Promise<{ list: { id: string; title: string | null;
	type: string | null; owner: string | null }[]; failed: boolean }> {
	// A dependency read that failed is not "no dependents": the same rule as dataOf, because the portal's own record is
	// the other half of the answer and losing it quietly is how a report ends up saying "safe" about nothing.
	try {
		const res = await ctx.request(`${base(ctx)}/content/items/${itemId}/dependencies/listDependentsTo`);
		const list: any[] = res?.list ?? [];
		return { failed: false, list: list.map((d: any) => ({ id: String(d.id), title: d.title ?? null, type: d.type ?? null,
			owner: d.owner ?? null })) };
	} catch {
		return { list: [], failed: true };
	}
}

/** The item types whose documents name a layer: the ones a change to a layer breaks first. */
export const REFERENCING_TYPES = ["Web Map", "Web Mapping Application", "Dashboard", "Form", "StoryMap", "Insights",
	"Experience Builder", "Feature Collection", "Application"];

/**
 * The items whose DOCUMENT names the target, found by looking rather than by asking. A real portal's dependency index
 * is not immediate - a web map created a minute ago is in neither direction of it - and search matches item metadata,
 * never the content of a map, so neither can answer "what draws this layer" on its own. This walks the documents of the
 * item types that can name a layer, up to the cap, and records the exact path it found.
 */
async function scanDocuments(ctx: Ctx, hits: (document: unknown) => { path: string; key: string;
	kind: "item" | "service" | "layer" | "field" }[], skip: Set<string>, maxItems: number):
	Promise<{ references: Reference[]; scanned: number; truncated: boolean; failed: number }> {
	// Scoped to the organization: an unqualified search reaches ArcGIS Online's public content (a live run answered
	// 10,000 results, none of them the map created a minute earlier) and would scan the wrong items. Group-shared content
	// is included by access as well: an item shared to a group in this org is not an orgid match, and a map the scan
	// cannot see is a map that makes "nothing references this" wrong.
	const scope = ctx.props.orgId ? `(orgid:${ctx.props.orgId} OR access:shared)`
		: `(owner:${ctx.props.username} OR access:org OR access:shared OR access:private)`;
	const query = `(${REFERENCING_TYPES.map((t) => `type:"${t}"`).join(" OR ")}) AND ${scope}`;
	const references: Reference[] = [];
	let scanned = 0;
	let failed = 0;
	let truncated = false;
	const seen = new Set<string>(skip);
	let start = 1;
	while (scanned < maxItems) {
		const page = await ctx.request(`${base(ctx)}/search`, { q: query, num: Math.min(100, maxItems - scanned), start,
			sortField: "modified", sortOrder: "desc", f: "json" }).catch(() => null);
		const results: any[] = page?.results ?? [];
		if (!page) failed++;
		if (!results.length) break;
		for (const item of results) {
			if (scanned >= maxItems) {
				truncated = true;
				break;
			}
			if (!item?.id || seen.has(item.id)) continue;
			seen.add(item.id);
			const read = await dataOf(ctx, item.id);
			if (read.failed) failed++;
			if (!read.data) continue;
			scanned++;
			for (const hit of hits(read.data)) {
				references.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
					path: hit.path, ...judge(hit.path, hit.key, hit.kind) });
			}
		}
		if (results.length < 100) break;
		start += results.length;
	}
	return { references, scanned, truncated, failed };
}

/**
 * Reads an item's data. `data: null` is an item with no document (a service has none); `failed` is a read that did not
 * answer, which the report has to count: a document it could not read is not a document that does not reference this.
 */
async function dataOf(ctx: Ctx, id: string): Promise<{ data: unknown | null; failed: boolean }> {
	try {
		return { data: await ctx.request(`${base(ctx)}/content/items/${id}/data`, { f: "json" }), failed: false };
	} catch (error) {
		return { data: null, failed: !noDocument(error) };
	}
}

/**
 * An item with no data resource answers "Item does not have data" (a hosted feature service has none at all). That is
 * an answer about the item, not a read that failed - counting it as a failure made every field change on a hosted layer
 * read as unverified, which is the same as never warning at all.
 */
export function noDocument(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /does not have (a )?data|no data (document|resource)/i.test(message)
		|| (error as { status?: number } | null)?.status === 404;
}

export async function impact(ctx: Ctx, args: ImpactArgs): Promise<ImpactReport> {
	const maxItems = Math.max(1, Math.min(args.max_items ?? 25, 100));
	let itemId: string | null = null;
	let serviceUrl: string | null = null;
	let layerId: number | null = null;
	let title: string | null = null;
	let targetType: string | null = null;
	if (args.layer_url) {
		const parsed = parseLayerUrl(args.layer_url);
		serviceUrl = parsed.service;
		layerId = parsed.layerId;
		const owner = await serviceItem(ctx, serviceUrl);
		itemId = owner?.id ?? null;
		title = owner?.title ?? null;
		targetType = owner?.type ?? null;
	}
	if (args.item_id) {
		itemId = requireId(args.item_id);
		const it = await getItem(ctx, itemId);
		title = it.title ?? null;
		targetType = it.type ?? null;
		if (!serviceUrl && it.url) {
			try {
				const parsed = parseLayerUrl(it.url);
				serviceUrl = parsed.service;
			} catch {
				serviceUrl = null; // a web map's url is not a service: the item id is what matters there
			}
		}
	}
	if (!itemId && !serviceUrl) {
		throw new ArcGISError("Give item_id or layer_url: the target to measure.", "bad_argument");
	}
	const field = args.field?.trim() ?? null;
	const kind: ImpactReport["target"]["kind"] = field ? "field" : serviceUrl && layerId !== null ? "layer" : "item";

	// A field question is answered about the field alone, and only where the document points at this layer: the map that
	// draws the service does not break because an alias changed, and a same-named field on another layer is not this one.
	const needles: { kind: "item" | "service" | "layer" | "field"; text: string }[] = [];
	if (!field) {
		if (itemId) needles.push({ kind: "item", text: itemId });
		if (serviceUrl) needles.push({ kind: "service", text: serviceUrl.replace(/^https?:\/\//i, "") });
		if (serviceUrl && layerId !== null) needles.push({ kind: "layer", text: `${serviceUrl.replace(/^https?:\/\//i, "")}/${layerId}` });
	}
	const target: FieldTarget = { serviceUrl, layerId, itemId };
	const hitsIn = (document: unknown, depth: number) => field
		? findFieldReferences(document, field, target, depth)
		: findReferences(document, needles, depth);

	const references: Reference[] = [];
	let scanned = 0;
	let failed = 0;
	let truncated = false;
	const seen = new Set<string>();

	if (itemId) {
		// the target's own document: a field is used by its own layer as much as by anyone else. A type that never has a
		// data document is not read at all, rather than read and counted as a failure.
		if (!targetType || REFERENCING_TYPES.includes(targetType)) {
			const own = await dataOf(ctx, itemId);
			if (own.failed) failed++;
			if (own.data) {
				scanned++;
				for (const hit of hitsIn(own.data, 30)) {
					const verdict = judge(hit.path, hit.key, hit.kind);
					references.push({ item_id: itemId, title, type: null, owner: null, path: hit.path, ...verdict });
				}
			}
		}
		const found = await dependents(ctx, itemId);
		if (found.failed) failed++;
		const list = found.list;
		truncated = list.length > maxItems;
		for (const dependent of list.slice(0, maxItems)) {
			const key = dependent.id;
			if (seen.has(key)) continue;
			seen.add(key);
			const read = await dataOf(ctx, dependent.id);
			if (read.failed) failed++;
			const hits = read.data ? hitsIn(read.data, 30) : [];
			if (read.data) scanned++;
			if (read.failed) {
				// the document could not be read: the dependency record is all there is, and the report says which it is
				references.push({ item_id: dependent.id, title: dependent.title, type: dependent.type, owner: dependent.owner,
					path: null, severity: "informational",
					why: "the portal records this item as depending on the target, and its document could not be read" });
				continue;
			}
			if (!hits.length) {
				// a field question is only about items that name the field; an item-level question keeps the record even
				// when the document does not name the target, because the portal says the dependency exists
				if (field) continue;
				// the portal says it depends on the target even though its document does not name it: keep the record,
				// because a person reading the report would otherwise wonder why it appeared at all
				references.push({ item_id: dependent.id, title: dependent.title, type: dependent.type, owner: dependent.owner,
					path: null, severity: "informational",
					why: "the portal records this item as depending on the target; its document does not name it" });
				continue;
			}
			for (const hit of hits) {
				const verdict = judge(hit.path, hit.key, hit.kind);
				references.push({ item_id: dependent.id, title: dependent.title, type: dependent.type, owner: dependent.owner,
					path: hit.path, ...verdict });
			}
		}
	}

	// the dependency records are the portal's own answer, but they are not immediate and they miss what a document
	// says: the scan covers both, and a reference found twice is kept once
	if (itemId) {
		const skip = new Set<string>([itemId, ...references.map((r) => r.item_id ?? "").filter(Boolean)]);
		const found = await scanDocuments(ctx, (doc) => hitsIn(doc, args.max_depth ?? 30), skip, maxItems);
		scanned += found.scanned;
		failed += found.failed;
		truncated = truncated || found.truncated;
		for (const ref of found.references) {
			if (!references.some((r) => r.item_id === ref.item_id && r.path === ref.path)) references.push(ref);
		}
	}

	const counts: Record<Severity, number> = { will_break: 0, will_degrade: 0, informational: 0 };
	for (const ref of references) counts[ref.severity]++;
	const items = new Set(references.map((r) => r.item_id).filter(Boolean)).size;
	const worst = references.filter((r) => r.severity === "will_break");
	const names = worst.slice(0, 3).map((r) => r.title ?? r.item_id).join(", ");
	// what the report could not look at is part of the answer: an empty list from an incomplete scan is not "safe"
	// a read that failed and a scan that stopped early are what make an answer incomplete. A search that found nothing to
	// read is a complete answer about a portal with nothing in it, and calling that unverified is how a warning gets
	// ignored - the same harm as the false "safe" it replaced.
	const gaps: string[] = [];
	if (failed) gaps.push(`${failed} item document(s) could not be read`);
	if (truncated) gaps.push(`the scan stopped at ${maxItems} item(s)`);
	const incomplete = gaps.length > 0;
	const summary = references.length === 0
		? (incomplete
			? `No reference was found in the ${scanned} item document(s) that were read, and nothing here proves the change is `
				+ `safe: ${gaps.join("; ")}. Treat it as unverified rather than safe.`
			: `Nothing references this ${kind} in the portal: ${scanned} item document(s) checked, and the portal records no `
				+ "dependency. Changing it is safe as far as this report can see.")
		: `${items} item(s) reference this ${kind}: ${counts.will_break} will break, ${counts.will_degrade} will degrade, `
			+ `${counts.informational} informational. ${counts.will_break ? `Breaks first: ${names}. ` : ""}`
			+ `${scanned} item document(s) checked${truncated ? `, and the dependent list was capped at ${maxItems}` : ""}.`
			+ (incomplete ? ` Not fully checked: ${gaps.join("; ")}.` : "");

	return {
		target: { kind, item_id: itemId, service_url: serviceUrl, layer_id: layerId, field, title },
		references,
		counts,
		summary,
		checked: { dependents: seen.size, scanned, truncated, failed },
	};
}
