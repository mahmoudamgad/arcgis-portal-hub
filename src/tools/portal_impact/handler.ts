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
	checked: { dependents: number; scanned: number; truncated: boolean };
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

/** The dependents the portal records, and the item card for each: the portal's own answer to "what uses this". */
async function dependents(ctx: Ctx, itemId: string): Promise<{ id: string; title: string | null; type: string | null;
	owner: string | null }[]> {
	const res = await ctx.request(`${base(ctx)}/content/items/${itemId}/dependencies/listDependentsTo`).catch(() => null);
	const list: any[] = res?.list ?? [];
	return list.map((d: any) => ({ id: String(d.id), title: d.title ?? null, type: d.type ?? null, owner: d.owner ?? null }));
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
async function scanDocuments(ctx: Ctx, needles: { kind: "item" | "service" | "layer" | "field"; text: string }[],
	skip: Set<string>, maxItems: number, maxDepth: number): Promise<{ references: Reference[]; scanned: number; truncated: boolean }> {
	// Scoped to the organization and the user, newest first: an unqualified search reaches ArcGIS Online's public content
	// (a live run answered 10,000 results, none of them the map created a minute earlier) and would scan the wrong items.
	const query = `(${REFERENCING_TYPES.map((t) => `type:"${t}"`).join(" OR ")}) `
		+ `AND (owner:${ctx.props.username} OR access:org OR access:private)`;
	const references: Reference[] = [];
	let scanned = 0;
	let truncated = false;
	const seen = new Set<string>(skip);
	let start = 1;
	while (scanned < maxItems) {
		const page = await ctx.request(`${base(ctx)}/search`, { q: query, num: Math.min(100, maxItems - scanned), start,
			sortField: "modified", sortOrder: "desc", f: "json" }).catch(() => null);
		const results: any[] = page?.results ?? [];
		if (!results.length) break;
		for (const item of results) {
			if (scanned >= maxItems) {
				truncated = true;
				break;
			}
			if (!item?.id || seen.has(item.id)) continue;
			seen.add(item.id);
			const data = await dataOf(ctx, item.id);
			if (!data) continue;
			scanned++;
			for (const hit of findReferences(data, needles, maxDepth)) {
				references.push({ item_id: item.id, title: item.title ?? null, type: item.type ?? null, owner: item.owner ?? null,
					path: hit.path, ...judge(hit.path, hit.key, hit.kind) });
			}
		}
		if (results.length < 100) break;
		start += results.length;
	}
	return { references, scanned, truncated };
}

/** Reads an item's data without failing the whole report when the item has none (a service has no document). */
async function dataOf(ctx: Ctx, id: string): Promise<unknown | null> {
	try {
		return await ctx.request(`${base(ctx)}/content/items/${id}/data`, { f: "json" });
	} catch {
		return null;
	}
}

export async function impact(ctx: Ctx, args: ImpactArgs): Promise<ImpactReport> {
	const maxItems = Math.max(1, Math.min(args.max_items ?? 25, 100));
	let itemId: string | null = null;
	let serviceUrl: string | null = null;
	let layerId: number | null = null;
	let title: string | null = null;
	if (args.layer_url) {
		const parsed = parseLayerUrl(args.layer_url);
		serviceUrl = parsed.service;
		layerId = parsed.layerId;
		const owner = await serviceItem(ctx, serviceUrl);
		itemId = owner?.id ?? null;
		title = owner?.title ?? null;
	}
	if (args.item_id) {
		itemId = requireId(args.item_id);
		const it = await getItem(ctx, itemId);
		title = it.title ?? null;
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
	const kind: ImpactReport["target"]["kind"] = args.field ? "field" : serviceUrl && layerId !== null ? "layer" : "item";

	// A field question is answered about the field alone: the map that draws the service does not break because an
	// alias changed, and mixing the two would bury the references that do matter under ones that cannot.
	const needles: { kind: "item" | "service" | "layer" | "field"; text: string }[] = [];
	if (args.field) {
		needles.push({ kind: "field", text: args.field.trim() });
	} else {
		if (itemId) needles.push({ kind: "item", text: itemId });
		if (serviceUrl) needles.push({ kind: "service", text: serviceUrl.replace(/^https?:\/\//i, "") });
		if (serviceUrl && layerId !== null) needles.push({ kind: "layer", text: `${serviceUrl.replace(/^https?:\/\//i, "")}/${layerId}` });
	}

	const references: Reference[] = [];
	let scanned = 0;
	let truncated = false;
	const seen = new Set<string>();

	if (itemId) {
		// the target's own document: a field is used by its own layer as much as by anyone else
		const own = await dataOf(ctx, itemId);
		if (own) {
			scanned++;
			for (const hit of findReferences(own, needles)) {
				const verdict = judge(hit.path, hit.key, hit.kind);
				references.push({ item_id: itemId, title, type: null, owner: null, path: hit.path, ...verdict });
			}
		}
		const list = await dependents(ctx, itemId);
		truncated = list.length > maxItems;
		for (const dependent of list.slice(0, maxItems)) {
			const key = dependent.id;
			if (seen.has(key)) continue;
			seen.add(key);
			const data = await dataOf(ctx, dependent.id);
			const hits = data ? findReferences(data, needles) : [];
			if (data) scanned++;
			if (!hits.length) {
				// a field question is only about items that name the field; an item-level question keeps the record even
				// when the document does not name the target, because the portal says the dependency exists
				if (args.field) continue;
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
		const found = await scanDocuments(ctx, needles, skip, maxItems, args.max_depth ?? 30);
		scanned += found.scanned;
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
	const summary = references.length === 0
		? `Nothing references this ${kind} in the portal: ${scanned} item document(s) checked, and the portal records no `
			+ "dependency. Changing it is safe as far as this report can see."
		: `${items} item(s) reference this ${kind}: ${counts.will_break} will break, ${counts.will_degrade} will degrade, `
			+ `${counts.informational} informational. ${counts.will_break ? `Breaks first: ${names}. ` : ""}`
			+ `${scanned} item document(s) checked${truncated ? `, and the dependent list was capped at ${maxItems}` : ""}.`;

	return {
		target: { kind, item_id: itemId, service_url: serviceUrl, layer_id: layerId, field: args.field?.trim() ?? null, title },
		references,
		counts,
		summary,
		checked: { dependents: seen.size, scanned, truncated },
	};
}
