/**
 * portal_layer_query: read a feature layer or table: describe (fields, capabilities, count) | query (paged rows,
 * dates as ISO UTC, or GeoJSON) | count | stats ("sum:POP" shorthand, group_by) | distinct (a field's values) | extent
 * (where the matching features are). query, count, stats, distinct and extent also filter by place: a point, a box or
 * any geometry, optionally within a distance of it. What comes back is capped by size (max_chars), not only by rows:
 * the rows that did not fit are the next page.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { iso } from "../shared/format";
import { noteLayer, resolveLayer } from "../shared/lookup";

export const MAX_ROWS = 1000;
export const DEFAULT_MAX_CHARS = 40_000; // about 10,000 tokens of rows
export const MAX_MAX_CHARS = 400_000;

export type LayerQueryArgs = {
	action?: "describe" | "query" | "count" | "stats" | "distinct" | "extent" | "attachments" | "related";
	format?: "rows" | "geojson";
	max_chars?: number;
	object_ids?: number[];
	relationship_id?: number | string;
	target: string;
	layer?: number | string;
	where?: string;
	fields?: string[];
	limit?: number;
	offset?: number;
	order_by?: string;
	return_geometry?: boolean;
	stats?: (string | Record<string, unknown>)[];
	group_by?: string;
	out_sr?: number;
} & SpatialArgs;

export type SpatialArgs = {
	geometry?: number[] | Record<string, unknown>;
	geometry_sr?: number;
	spatial_rel?: keyof typeof SPATIAL_RELS;
	distance?: number;
	units?: keyof typeof DISTANCE_UNITS;
};

export const SPATIAL_RELS = { intersects: "esriSpatialRelIntersects", contains: "esriSpatialRelContains",
	within: "esriSpatialRelWithin", crosses: "esriSpatialRelCrosses", touches: "esriSpatialRelTouches",
	overlaps: "esriSpatialRelOverlaps", envelope_intersects: "esriSpatialRelEnvelopeIntersects" } as const;
export const DISTANCE_UNITS = { meters: "esriSRUnit_Meter", kilometers: "esriSRUnit_Kilometer", feet: "esriSRUnit_Foot",
	miles: "esriSRUnit_StatuteMile" } as const;

/**
 * The query parameters of a spatial filter: geometry is a point [x, y], a box [xmin, ymin, xmax, ymax] or Esri
 * geometry JSON (x/y, rings, paths, points or xmin...), in longitude/latitude unless geometry_sr (or the geometry's
 * own spatialReference) says otherwise. distance turns it into "within that distance of the geometry".
 */
export function spatialFilter(args: SpatialArgs): Record<string, unknown> {
	if (args.geometry === undefined) {
		if (args.distance !== undefined || args.spatial_rel) {
			throw new ArcGISError("distance and spatial_rel need a geometry (e.g. [31.24, 30.04] for a point).", "bad_argument");
		}
		return {};
	}
	const { geometry, geometryType } = esriGeometry(args.geometry);
	const rel = SPATIAL_RELS[args.spatial_rel ?? "intersects"];
	if (!rel) throw new ArcGISError(`spatial_rel must be ${Object.keys(SPATIAL_RELS).join(" | ")}.`, "bad_argument");
	const sr = (geometry.spatialReference as any)?.wkid ?? (geometry.spatialReference as any)?.latestWkid ?? args.geometry_sr ?? 4326;
	refuseImplausible(geometry, sr);
	const out: Record<string, unknown> = { geometry, geometryType, inSR: sr, spatialRel: rel };
	if (args.distance !== undefined) {
		if (!(args.distance > 0)) throw new ArcGISError("distance must be greater than 0.", "bad_argument");
		const units = DISTANCE_UNITS[args.units ?? "meters"];
		if (!units) throw new ArcGISError(`units must be ${Object.keys(DISTANCE_UNITS).join(" | ")}.`, "bad_argument");
		Object.assign(out, { distance: args.distance, units });
	}
	return out;
}

/** True for a geographic coordinate system: the 4000-4999 range, which is what WKIDs for degrees look like. */
function geographic(wkid: number): boolean {
	return (wkid >= 4000 && wkid < 5000) || wkid === 4326;
}

/** Every x and y a geometry carries, whatever its shape. */
function coordinatesOf(geometry: Record<string, unknown>): { xs: number[]; ys: number[] } {
	const xs: number[] = [];
	const ys: number[] = [];
	const take = (pair: unknown) => {
		if (Array.isArray(pair) && pair.length >= 2) {
			const [x, y] = pair.map(Number);
			if (Number.isFinite(x) && Number.isFinite(y)) {
				xs.push(x);
				ys.push(y);
			}
		}
	};
	if (Array.isArray((geometry as any).points)) for (const pt of (geometry as any).points) take(pt);
	if (Array.isArray((geometry as any).paths)) for (const path of (geometry as any).paths) for (const pt of path) take(pt);
	if (Array.isArray((geometry as any).rings)) for (const ring of (geometry as any).rings) for (const pt of ring) take(pt);
	if ("xmin" in geometry) {
		take([geometry.xmin, geometry.ymin]);
		take([geometry.xmax, geometry.ymax]);
	}
	if ("x" in geometry) take([geometry.x, geometry.y]);
	return { xs, ys };
}

/**
 * Refuses a geometry whose numbers cannot be in the system the caller declared. Degrees are the default, so a
 * projected coordinate (3478000, 3510000) sent as degrees would quietly match nothing; and the other way round, a
 * longitude/latitude pair declared as metres would be read as a point off the coast of Africa. Both are refused with
 * the number that gave it away and what to pass instead - never accepted silently.
 */
export function refuseImplausible(geometry: Record<string, unknown>, sr: number): void {
	const { xs, ys } = coordinatesOf(geometry);
	if (!xs.length) return;
	const inDegrees = xs.every((x) => Math.abs(x) <= 180) && ys.every((y) => Math.abs(y) <= 90);
	if (geographic(sr) && !inDegrees) {
		const x = xs.find((v) => Math.abs(v) > 180) ?? xs[0];
		const y = ys.find((v) => Math.abs(v) > 90) ?? ys[0];
		throw new ArcGISError(`The geometry is in ${sr} (degrees), but its values are not longitude/latitude: `
			+ `x=${x}, y=${y}. They look like projected metres (web mercator, a national grid, state plane). Pass `
			+ "geometry_sr with the WKID those numbers are in - the layer's own spatial reference is on the describe "
			+ "action - and they are projected to the layer automatically.", "bad_argument");
	}
	if (!geographic(sr) && inDegrees) {
		throw new ArcGISError(`geometry_sr says ${sr} (projected), but the values look like longitude/latitude: `
			+ `x=${xs[0]}, y=${ys[0]}. Drop geometry_sr (the default is 4326) if they are lon/lat: they are then `
			+ "projected to the layer's own spatial reference for you. Pass metres instead if they really are in "
			+ `${sr}.`, "bad_argument");
	}
}

const MERCATOR_LIMIT = 20037508.342789244;

/** Web mercator <-> longitude/latitude, in code, so the common pair needs no round trip and no server contract. */
export function projectGeometry(geometry: Record<string, unknown>, from: number, to: number): Record<string, unknown> | null {
	const mercator = (wkid: number) => wkid === 3857 || wkid === 102100 || wkid === 102113 || wkid === 900913;
	const pair = (from === 4326 && mercator(to)) ? "to-mercator" : (mercator(from) && to === 4326) ? "to-degrees" : null;
	if (!pair) return null;
	const move = (x: number, y: number): [number, number] => {
		if (pair === "to-mercator") {
			const mx = (x * MERCATOR_LIMIT) / 180;
			const my = (Math.log(Math.tan((Math.PI / 4) + ((Math.max(-85.06, Math.min(85.06, y)) * Math.PI) / 360))) * 180 / Math.PI)
				* (MERCATOR_LIMIT / 180);
			return [mx, my];
		}
		const lon = (x / MERCATOR_LIMIT) * 180;
		const lat = (Math.atan(Math.exp((y / MERCATOR_LIMIT) * Math.PI)) * 360) / Math.PI - 90;
		return [lon, lat];
	};
	const round = (n: number) => Math.round(n * 1e6) / 1e6;
	const walk = (list: unknown): unknown => Array.isArray(list) ? list.map((pt) => {
		if (Array.isArray(pt) && pt.length >= 2) {
			const [x, y] = move(Number(pt[0]), Number(pt[1]));
			return [round(x), round(y), ...pt.slice(2)];
		}
		return walk(pt);
	}) : list;
	const out: Record<string, unknown> = { ...geometry };
	if ("points" in out) out.points = walk(out.points);
	if ("paths" in out) out.paths = walk(out.paths);
	if ("rings" in out) out.rings = walk(out.rings);
	if ("x" in out && "y" in out) {
		const [x, y] = move(Number(out.x), Number(out.y));
		out.x = round(x);
		out.y = round(y);
	}
	if ("xmin" in out) {
		const [x1, y1] = move(Number(out.xmin), Number(out.ymin));
		const [x2, y2] = move(Number(out.xmax), Number(out.ymax));
		out.xmin = round(Math.min(x1, x2));
		out.ymin = round(Math.min(y1, y2));
		out.xmax = round(Math.max(x1, x2));
		out.ymax = round(Math.max(y1, y2));
	}
	return out;
}

/**
 * The query's geometry in the layer's own spatial reference: projected in code for the common pair, and otherwise
 * sent with its own inSR, which the layer projects (that is what inSR is for). `projected` is reported either way, so
 * the answer says which system the numbers came from.
 */
export function alignToLayer(sp: Record<string, unknown>, layerSr: { wkid?: number; latestWkid?: number } | null | undefined):
	{ params: Record<string, unknown>; projected: { from: number; to: number; how: "client" | "server" } | null } {
	const declared = Number(sp.inSR);
	const target = Number(layerSr?.latestWkid ?? layerSr?.wkid);
	if (!sp.geometryType || !target || !declared || declared === target) return { params: sp, projected: null };
	const moved = projectGeometry(sp.geometry as Record<string, unknown>, declared, target);
	if (moved) return { params: { ...sp, geometry: moved, inSR: target }, projected: { from: declared, to: target, how: "client" } };
	return { params: sp, projected: { from: declared, to: target, how: "server" } };
}

/** A point [x, y], a box [xmin, ymin, xmax, ymax] or Esri geometry JSON -> the Esri geometry and its type. */
export function esriGeometry(g: number[] | Record<string, unknown>): { geometry: Record<string, unknown>; geometryType: string } {
	let geometry: Record<string, unknown> = {};
	let geometryType: string | null = null;
	if (Array.isArray(g)) {
		if (!g.every((n) => typeof n === "number" && Number.isFinite(n))) throw new ArcGISError("geometry numbers must be finite.", "bad_argument");
		if (g.length === 2) [geometry, geometryType] = [{ x: g[0], y: g[1] }, "esriGeometryPoint"];
		else if (g.length === 4) {
			[geometry, geometryType] = [{ xmin: Math.min(g[0], g[2]), ymin: Math.min(g[1], g[3]), xmax: Math.max(g[0], g[2]),
				ymax: Math.max(g[1], g[3]) }, "esriGeometryEnvelope"];
		}
	} else if (g && typeof g === "object") {
		geometry = g;
		geometryType = g.rings ? "esriGeometryPolygon" : g.paths ? "esriGeometryPolyline" : g.points ? "esriGeometryMultipoint"
			: "xmin" in g ? "esriGeometryEnvelope" : "x" in g && "y" in g ? "esriGeometryPoint" : null;
	}
	if (!geometryType) {
		throw new ArcGISError("geometry must be a point [x, y], a box [xmin, ymin, xmax, ymax], or Esri geometry JSON "
			+ "(x/y, rings, paths, points or xmin/ymin/xmax/ymax).", "bad_argument");
	}
	return { geometry, geometryType };
}

/**
 * The rows that fit in maxChars of JSON, always at least one. A layer with long text or many fields can answer a
 * modest row limit with megabytes; the model's context is the scarce thing, so size is capped and the rest is paged.
 */
export function capRows<T>(rows: T[], maxChars: number): T[] {
	const kept: T[] = [];
	let size = 2;
	for (const row of rows) {
		size += JSON.stringify(row).length + 1;
		if (kept.length && size > maxChars) break;
		kept.push(row);
	}
	return kept;
}

function maxCharsOf(args: LayerQueryArgs): number {
	return Math.max(1000, Math.min(Math.trunc(args.max_chars ?? DEFAULT_MAX_CHARS), MAX_MAX_CHARS));
}

function cutNote(kept: number, all: number, maxChars: number, how: string) {
	return kept < all ? { truncated: `${kept} of ${all} fit in max_chars=${maxChars}; ${how}` } : {};
}

/** What a spatial filter did, in the answer. */
function spatialNote(sp: Record<string, unknown>, args: SpatialArgs) {
	if (!sp.geometryType) return {};
	// the geometry came in in one system and went out in the layer's: say so rather than letting the reader guess
	const declared = Number((sp.geometry as any)?.spatialReference?.wkid ?? args.geometry_sr ?? 4326);
	const sent = Number(sp.inSR);
	return { spatial: { geometry: String(sp.geometryType).replace("esriGeometry", "").toLowerCase(), relation: args.spatial_rel ?? "intersects",
		sr: sp.inSR, ...(sent && declared !== sent ? { projected: { from: declared, to: sent } } : {}),
		...(sp.distance ? { within: `${sp.distance} ${args.units ?? "meters"}` } : {}) } };
}

export function parseStats(stats: (string | Record<string, unknown>)[]): Record<string, unknown>[] {
	const kinds: Record<string, string> = { avg: "avg", mean: "avg", sum: "sum", min: "min", max: "max", count: "count",
		stddev: "stddev", var: "var" };
	return stats.map((s) => {
		if (typeof s === "object" && s) return s;
		const [kindRaw, field] = String(s).split(":", 2);
		const kind = kinds[(kindRaw ?? "").toLowerCase()];
		if (!kind || !field) {
			throw new ArcGISError(`Bad stat '${s}'; use kind:field (sum|avg|min|max|count|stddev|var).`, "bad_argument");
		}
		return { statisticType: kind, onStatisticField: field, outStatisticFieldName: `${kind}_${field}`.slice(0, 30) };
	});
}

/** Feature JSON -> attribute rows; date fields -> ISO 8601 UTC; huge geometries are replaced by a note. */
export function rowsFrom(features: any[], fields: any[] | undefined, withGeometry: boolean): Record<string, unknown>[] {
	const dates = new Set((fields ?? []).filter((f) => f.type === "esriFieldTypeDate").map((f) => f.name));
	return features.map((f) => {
		const row: Record<string, unknown> = { ...(f.attributes ?? {}) };
		for (const k of Object.keys(row)) if (dates.has(k)) row[k] = iso(row[k]);
		if (withGeometry && f.geometry) {
			const text = JSON.stringify(f.geometry);
			row._geometry = text.length <= 4000 ? f.geometry : { note: `geometry of ${text.length} chars omitted` };
		}
		return row;
	});
}

const MAX_PER_FEATURE_CALLS = 20; // per-feature fallback when the layer cannot queryAttachments

function attachmentCard(layerUrl: string, oid: number, a: any) {
	return { id: a.id, name: a.name, content_type: a.contentType ?? null, size: a.size ?? null, keywords: a.keywords || null,
		url: `${layerUrl}/${oid}/attachments/${a.id}` };
}

/** Attachments per feature: queryAttachments when the layer supports it, otherwise <oid>/attachments per feature. */
async function attachments(ctx: Ctx, url: string, args: LayerQueryArgs) {
	const p = await ctx.request(url);
	if (!p.hasAttachments) {
		throw new ArcGISError("This layer has no attachments (portal_layer_schema action=enable_attachments can turn them on).",
			"no_attachments");
	}
	const ids = (args.object_ids ?? []).map(Number).filter(Number.isInteger);
	if (!ids.length && !args.where) throw new ArcGISError("object_ids or where is required.", "bad_argument");
	if (p.advancedQueryCapabilities?.supportsQueryAttachments) {
		const res = await ctx.request(`${url}/queryAttachments`, {
			objectIds: ids.length ? ids.join(",") : undefined, definitionExpression: ids.length ? undefined : args.where,
			returnMetadata: false,
		});
		const groups = (res.attachmentGroups ?? []).map((g: any) => ({ object_id: g.parentObjectId,
			attachments: (g.attachmentInfos ?? []).map((a: any) => attachmentCard(url, g.parentObjectId, a)) }));
		return { layer: p.name, features: groups.length, groups, download: "Each url needs your sign-in (token)." };
	}
	let list = ids;
	if (!list.length) list = ((await ctx.request(`${url}/query`, { where: args.where, returnIdsOnly: true })).objectIds ?? []);
	const capped = list.slice(0, MAX_PER_FEATURE_CALLS);
	const groups = await Promise.all(capped.map(async (oid: number) => {
		const res = await ctx.request(`${url}/${oid}/attachments`);
		return { object_id: oid, attachments: (res.attachmentInfos ?? []).map((a: any) => attachmentCard(url, oid, a)) };
	}));
	return { layer: p.name, features: groups.length, groups,
		truncated: list.length > capped.length ? `only the first ${capped.length} of ${list.length} features` : null };
}

/** Records related to some features through one of the layer's relationships (id or name). */
async function related(ctx: Ctx, url: string, args: LayerQueryArgs) {
	const ids = (args.object_ids ?? []).map(Number).filter(Number.isInteger);
	if (!ids.length) throw new ArcGISError("object_ids is required.", "bad_argument");
	const p = await ctx.request(url);
	const rels: any[] = p.relationships ?? [];
	if (!rels.length) throw new ArcGISError("This layer has no relationships.", "no_relationships");
	const ref = args.relationship_id ?? rels[0].id;
	const rel = rels.find((r) => String(r.id) === String(ref) || String(r.name).toLowerCase() === String(ref).toLowerCase());
	if (!rel) {
		throw new ArcGISError(`No relationship '${ref}'. The layer has: ${rels.map((r) => `${r.id} (${r.name})`).join(", ")}.`,
			"bad_argument");
	}
	const res = await ctx.request(`${url}/queryRelatedRecords`, {
		objectIds: ids.join(","), relationshipId: rel.id, outFields: args.fields?.length ? args.fields.join(",") : "*",
		returnGeometry: false,
	});
	// the size cap is shared by the groups, in order: what did not fit is asked for again with fewer object_ids
	const maxChars = maxCharsOf(args);
	let room = maxChars;
	let all = 0;
	let kept = 0;
	const groups = (res.relatedRecordGroups ?? []).map((g: any) => {
		const rows = rowsFrom((g.relatedRecords ?? []).slice(0, MAX_ROWS), res.fields, false);
		const records = room > 0 ? capRows(rows, room) : [];
		room -= JSON.stringify(records).length;
		all += rows.length;
		kept += records.length;
		return { object_id: g.objectId, records };
	});
	return { layer: p.name, relationship: { id: rel.id, name: rel.name, related_table_id: rel.relatedTableId }, groups,
		...cutNote(kept, all, maxChars, "ask for fewer object_ids or fields, or raise max_chars") };
}

function describeFields(fields: any[] = []) {
	return fields.map((f) => ({
		name: f.name, type: String(f.type ?? "").replace("esriFieldType", ""), alias: f.alias ?? null,
		nullable: f.nullable ?? null, editable: f.editable ?? null, length: f.length ?? null,
		domain: f.domain ? { name: f.domain.name, type: f.domain.type, codes: f.domain.codedValues?.length ?? null,
			range: f.domain.range ?? null } : null,
	}));
}

export async function layerQuery(ctx: Ctx, args: LayerQueryArgs) {
	// the resolution is read once here, so a layer given by position rather than id is reported on every action
	const res = await resolveLayer(ctx, args.target, args.layer ?? 0);
	return noteLayer(res, () => layerQueryBody(ctx, args, res.url));
}

async function layerQueryBody(ctx: Ctx, args: LayerQueryArgs, url: string) {
	const action = args.action ?? "query";
	let sp = spatialFilter(args); // checked before any request
	// the geometry goes out in the layer's own spatial reference: projected here for the common pair, and otherwise
	// sent with its inSR for the layer to project. The plausibility rail already refused a geometry that cannot be in
	// the system the caller declared, so nothing is accepted silently.
	if (sp.geometryType) {
		const layerSr = (await ctx.request(url).catch(() => null))?.spatialReference ?? null;
		sp = alignToLayer(sp, layerSr).params;
	}
	const where = args.where?.trim() || "1=1";
	const maxChars = maxCharsOf(args);
	if (action === "describe") {
		const [p, count] = await Promise.all([ctx.request(url), ctx.request(`${url}/query`, { where: "1=1", returnCountOnly: true })]);
		return {
			name: p.name, type: p.type, url, geometryType: p.geometryType ?? null, objectIdField: p.objectIdField ?? null,
			globalIdField: p.globalIdField || null, displayField: p.displayField || null, count: count.count ?? null,
			capabilities: p.capabilities ?? null, maxRecordCount: p.maxRecordCount ?? null,
			hasAttachments: p.hasAttachments ?? null, editorTracking: p.editFieldsInfo ?? null,
			viewDefinitionQuery: p.viewDefinitionQuery || null, isView: p.isView ?? null,
			spatialReference: p.extent?.spatialReference ?? null, fields: describeFields(p.fields),
			relationships: (p.relationships ?? []).map((r: any) => ({ id: r.id, name: r.name, related_table_id: r.relatedTableId,
				cardinality: r.cardinality ?? null, role: r.role ?? null, key_field: r.keyField ?? null })),
		};
	}
	if (action === "attachments") return attachments(ctx, url, args);
	if (action === "related") return related(ctx, url, args);
	if (action === "count") {
		const res = await ctx.request(`${url}/query`, { where, ...sp, returnCountOnly: true });
		return { where, ...spatialNote(sp, args), count: res.count ?? null };
	}
	if (action === "stats") {
		if (!args.stats?.length) {
			throw new ArcGISError('stats is required, e.g. ["sum:POP", "avg:INCOME", "count:OBJECTID"].', "bad_argument");
		}
		const res = await ctx.request(`${url}/query`, {
			where, ...sp, outStatistics: parseStats(args.stats), groupByFieldsForStatistics: args.group_by,
			orderByFields: args.order_by, returnGeometry: false,
		});
		const all = rowsFrom((res.features ?? []).slice(0, MAX_ROWS), [], false);
		const rows = capRows(all, maxChars);
		return { where, ...spatialNote(sp, args), group_by: args.group_by ?? null, rows,
			...cutNote(rows.length, all.length, maxChars, "narrow where or group_by, or raise max_chars") };
	}
	if (action === "distinct") {
		if (!args.fields?.length) {
			throw new ArcGISError('fields is required: the field(s) whose distinct values you want, e.g. ["STATUS"].', "bad_argument");
		}
		// no resultOffset / resultRecordCount: paging an aggregated query is a capability many layers lack
		const res = await ctx.request(`${url}/query`, {
			where, ...sp, outFields: args.fields.join(","), returnDistinctValues: true, returnGeometry: false,
			orderByFields: args.order_by ?? args.fields.join(","),
		});
		const limit = Math.max(1, Math.min(Math.trunc(args.limit ?? 200), MAX_ROWS));
		const all = rowsFrom(res.features ?? [], res.fields, false);
		const rows = capRows(all.slice(0, limit), maxChars);
		const one = args.fields.length === 1 ? args.fields[0] : null;
		return {
			where, ...spatialNote(sp, args), fields: args.fields, count: rows.length,
			...(one ? { values: rows.map((r) => r[one] ?? null) } : { rows }),
			more: rows.length < all.length || Boolean(res.exceededTransferLimit) ? "there are more values: narrow where" : null,
		};
	}
	if (action === "extent") {
		const res = await ctx.request(`${url}/query`, { where, ...sp, returnExtentOnly: true, returnCountOnly: true,
			outSR: args.out_sr ?? 4326 });
		const e = res.extent;
		const box = e ? [e.xmin, e.ymin, e.xmax, e.ymax].map(Number) : [];
		const found = box.length === 4 && box.every(Number.isFinite); // no features: extent is null (or NaN on older servers)
		return { where, ...spatialNote(sp, args), count: res.count ?? null, extent: found ? box : null,
			sr: found ? e.spatialReference?.wkid ?? args.out_sr ?? 4326 : null, order: "[xmin, ymin, xmax, ymax]" };
	}
	if (action !== "query") {
		throw new ArcGISError("action must be describe | query | count | stats | distinct | extent | attachments | related.", "bad_action");
	}
	const limit = Math.max(1, Math.min(Math.trunc(args.limit ?? 50), MAX_ROWS));
	const offset = Math.max(0, Math.trunc(args.offset ?? 0));
	const paging = "continue with offset=next_offset, ask for fewer fields, or raise max_chars";
	if ((args.format ?? "rows") === "geojson") {
		// f=geojson: the service itself writes RFC 7946 features, always in longitude/latitude
		const res = await ctx.request(`${url}/query`, {
			where, ...sp, outFields: args.fields?.length ? args.fields.join(",") : "*", returnGeometry: true, outSR: 4326,
			resultOffset: offset, resultRecordCount: limit, orderByFields: args.order_by, f: "geojson",
		});
		const all: unknown[] = res.features ?? [];
		const features = capRows(all, maxChars);
		const more = features.length < all.length || all.length >= limit
			|| Boolean(res.properties?.exceededTransferLimit ?? res.exceededTransferLimit);
		return {
			where, ...spatialNote(sp, args), format: "geojson", count: features.length, offset,
			next_offset: more ? offset + features.length : null, geojson: { type: "FeatureCollection", features },
			...cutNote(features.length, all.length, maxChars, paging),
			note: "WGS84 longitude/latitude; date properties are epoch milliseconds",
		};
	}
	const res = await ctx.request(`${url}/query`, {
		where, ...sp, outFields: args.fields?.length ? args.fields.join(",") : "*", returnGeometry: Boolean(args.return_geometry),
		outSR: args.return_geometry ? args.out_sr : undefined, resultOffset: offset, resultRecordCount: limit, orderByFields: args.order_by,
	});
	const all = rowsFrom(res.features ?? [], res.fields, Boolean(args.return_geometry));
	const rows = capRows(all, maxChars);
	const more = rows.length < all.length || all.length >= limit || Boolean(res.exceededTransferLimit);
	const hasDates = (res.fields ?? []).some((f: any) => f.type === "esriFieldTypeDate");
	return {
		where, ...spatialNote(sp, args), count: rows.length, offset, next_offset: more ? offset + rows.length : null, rows,
		...cutNote(rows.length, all.length, maxChars, paging),
		dates: hasDates ? "ISO 8601 UTC (stored as epoch ms)" : null,
	};
}
