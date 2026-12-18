/**
 * The demo's ArcGIS: a fetch that answers from the sample dataset instead of the network.
 *
 * It is installed as `globalThis.fetch` for a demo process, and nothing else in that process talks to ArcGIS, so a demo
 * deployment has no portal, no token and no way to reach one. Two refusals make that a property of the code rather than
 * a promise: a URL on any other host is refused, and a path the dataset does not describe is refused. Both say they are
 * the demo's answer, so a tool result never reads like a portal error.
 */
import {
	DEMO_GROUPS, DEMO_ITEMS, DEMO_ORG_ID, DEMO_PORTAL, DEMO_SERVICES, DEMO_USER, DEMO_USERS, DEMO_VERSION,
	type DemoFeature, type DemoItem, type DemoLayer, type DemoService,
} from "./dataset";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

/** The demo host: everything the dataset describes lives on it, and nothing else may be asked for. */
const DEMO_HOST = new URL(DEMO_PORTAL).hostname;

/** A where clause the dataset cannot answer: said plainly rather than answered with everything. */
export class DemoQueryError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DemoQueryError";
	}
}

// --- the where clause ---------------------------------------------------------------------------------

type Tok = { t: "id" | "num" | "str" | "op" | "lp" | "rp" | "comma"; v: string };
const OPERATORS = ["<=", ">=", "<>", "!=", "=", "<", ">"];

function tokenize(where: string): Tok[] {
	const tokens: Tok[] = [];
	let i = 0;
	while (i < where.length) {
		const ch = where[i];
		if (/\s/.test(ch)) { i++; continue; }
		if (ch === "(" || ch === ")" || ch === ",") { tokens.push({ t: ch === "(" ? "lp" : ch === ")" ? "rp" : "comma", v: ch }); i++; continue; }
		if (ch === "'") {
			let text = "";
			i++;
			for (;;) {
				if (i >= where.length) throw new DemoQueryError("unterminated string in the where clause");
				if (where[i] === "'") {
					if (where[i + 1] === "'") { text += "'"; i += 2; continue; }
					i++;
					break;
				}
				text += where[i++];
			}
			tokens.push({ t: "str", v: text });
			continue;
		}
		const op = OPERATORS.find((o) => where.startsWith(o, i));
		if (op) { tokens.push({ t: "op", v: op }); i += op.length; continue; }
		const num = /^-?\d+(?:\.\d+)?/.exec(where.slice(i));
		if (num) { tokens.push({ t: "num", v: num[0] }); i += num[0].length; continue; }
		const id = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(where.slice(i));
		if (id) { tokens.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
		throw new DemoQueryError(`unexpected '${ch}' in the where clause`);
	}
	return tokens;
}

type Node =
	| { kind: "and" | "or"; left: Node; right: Node }
	| { kind: "not"; node: Node }
	| { kind: "cmp"; field: string; op: string; value: string | number }
	| { kind: "like"; field: string; pattern: string }
	| { kind: "in"; field: string; values: (string | number)[] }
	| { kind: "null"; field: string; negate: boolean }
	| { kind: "const"; value: boolean };

class Parser {
	private at = 0;
	constructor(private readonly tokens: Tok[]) {}

	private word(): string | null {
		const tok = this.tokens[this.at];
		return tok && tok.t === "id" ? tok.v.toUpperCase() : null;
	}

	parse(): Node {
		const node = this.or();
		if (this.at !== this.tokens.length) throw new DemoQueryError("the where clause has more after a complete expression");
		return node;
	}

	private or(): Node {
		let left = this.and();
		while (this.word() === "OR") { this.at++; left = { kind: "or", left, right: this.and() }; }
		return left;
	}

	private and(): Node {
		let left = this.unary();
		while (this.word() === "AND") { this.at++; left = { kind: "and", left, right: this.unary() }; }
		return left;
	}

	private unary(): Node {
		if (this.word() === "NOT") { this.at++; return { kind: "not", node: this.unary() }; }
		return this.primary();
	}

	private primary(): Node {
		const tok = this.tokens[this.at];
		if (!tok) throw new DemoQueryError("the where clause ends early");
		if (tok.t === "lp") {
			this.at++;
			const node = this.or();
			const close = this.tokens[this.at];
			if (!close || close.t !== "rp") throw new DemoQueryError("a '(' is not closed");
			this.at++;
			return node;
		}
		if (tok.t !== "id") throw new DemoQueryError(`expected a field name, found '${tok.v}'`);
		const field = tok.v;
		this.at++;
		// 1=1 and 1=0 are the constants ArcGIS clients send
		if (/^\d+$/.test(field)) {
			const op = this.tokens[this.at];
			const value = this.tokens[this.at + 1];
			if (op?.t === "op" && value?.t === "num") {
				this.at += 2;
				return { kind: "const", value: compareNumbers(Number(field), op.v, Number(value.v)) };
			}
		}
		const next = this.word();
		if (next === "IS") {
			this.at++;
			let negate = false;
			if (this.word() === "NOT") { negate = true; this.at++; }
			if (this.word() !== "NULL") throw new DemoQueryError("IS must be followed by NULL or NOT NULL");
			this.at++;
			return { kind: "null", field, negate };
		}
		if (next === "LIKE") {
			this.at++;
			const pattern = this.tokens[this.at];
			if (!pattern || (pattern.t !== "str" && pattern.t !== "num")) throw new DemoQueryError("LIKE needs a pattern");
			this.at++;
			return { kind: "like", field, pattern: String(pattern.v) };
		}
		if (next === "IN") {
			this.at++;
			const open = this.tokens[this.at];
			if (!open || open.t !== "lp") throw new DemoQueryError("IN needs a '(' list");
			this.at++;
			const values: (string | number)[] = [];
			for (;;) {
				const value = this.tokens[this.at];
				if (!value) throw new DemoQueryError("the IN list is not closed");
				if (value.t === "rp") { this.at++; break; }
				if (value.t === "comma") { this.at++; continue; }
				if (value.t !== "str" && value.t !== "num") throw new DemoQueryError("IN takes literals");
				values.push(value.t === "num" ? Number(value.v) : value.v);
				this.at++;
			}
			return { kind: "in", field, values };
		}
		const op = this.tokens[this.at];
		if (!op || op.t !== "op") throw new DemoQueryError(`expected an operator after '${field}'`);
		this.at++;
		const value = this.tokens[this.at];
		if (!value) throw new DemoQueryError("the where clause ends after an operator");
		if (value.t === "id" && value.v.toUpperCase() === "NULL") {
			this.at++;
			return { kind: "null", field, negate: false };
		}
		if (value.t !== "str" && value.t !== "num") throw new DemoQueryError("expected a value");
		this.at++;
		return { kind: "cmp", field, op: op.v, value: value.t === "num" ? Number(value.v) : value.v };
	}
}

function compareNumbers(left: number, op: string, right: number): boolean {
	switch (op) {
		case "=": return left === right;
		case "<>": case "!=": return left !== right;
		case "<": return left < right;
		case ">": return left > right;
		case "<=": return left <= right;
		case ">=": return left >= right;
		default: throw new DemoQueryError(`'${op}' is not an operator the demo knows`);
	}
}

function compareValues(actual: unknown, op: string, expected: string | number): boolean {
	if (actual === null || actual === undefined) return false;
	if (typeof expected === "number") {
		const n = typeof actual === "number" ? actual : Number(actual);
		if (!Number.isFinite(n)) return false;
		return compareNumbers(n, op, expected);
	}
	const text = String(actual);
	const same = text.toLowerCase() === expected.toLowerCase();
	switch (op) {
		case "=": return same;
		case "<>": case "!=": return !same;
		case "<": return text < expected;
		case ">": return text > expected;
		case "<=": return text <= expected;
		case ">=": return text >= expected;
		default: throw new DemoQueryError(`'${op}' is not an operator the demo knows`);
	}
}

function likeToRegExp(pattern: string): RegExp {
	const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
	return new RegExp(`^${escaped}$`, "i");
}

function evaluate(node: Node, attributes: Record<string, unknown>): boolean {
	switch (node.kind) {
		case "const": return node.value;
		case "and": return evaluate(node.left, attributes) && evaluate(node.right, attributes);
		case "or": return evaluate(node.left, attributes) || evaluate(node.right, attributes);
		case "not": return !evaluate(node.node, attributes);
		case "cmp": return compareValues(attributes[node.field], node.op, node.value);
		case "like": {
			const actual = attributes[node.field];
			return actual === null || actual === undefined ? false : likeToRegExp(node.pattern).test(String(actual));
		}
		case "in": {
			const actual = attributes[node.field];
			if (actual === null || actual === undefined) return false;
			return node.values.some((v) => (typeof v === "number" ? Number(actual) === v
				: String(actual).toLowerCase() === v.toLowerCase()));
		}
		case "null": {
			const isNull = attributes[node.field] === null || attributes[node.field] === undefined;
			return node.negate ? !isNull : isNull;
		}
	}
}

/** The where clause as a predicate. A clause the demo cannot parse is refused, never read as "everything". */
export function whereClause(where: string | undefined): (attributes: Record<string, unknown>) => boolean {
	const text = String(where ?? "").trim();
	if (!text || text === "1=1") return () => true;
	const node = new Parser(tokenize(text)).parse();
	return (attributes) => evaluate(node, attributes);
}

// --- geometry filters ---------------------------------------------------------------------------------

type Box = { xmin: number; ymin: number; xmax: number; ymax: number };

function boxOfGeometry(value: unknown): Box | null {
	if (!value) return null;
	let shape: unknown = value;
	if (typeof shape === "string") {
		try { shape = JSON.parse(shape); } catch { return null; }
	}
	if (Array.isArray(shape)) {
		const nums = shape.map(Number).filter((n) => Number.isFinite(n));
		if (nums.length === 2) return { xmin: nums[0], ymin: nums[1], xmax: nums[0], ymax: nums[1] };
		if (nums.length >= 4) return { xmin: nums[0], ymin: nums[1], xmax: nums[2], ymax: nums[3] };
		return null;
	}
	if (typeof shape !== "object" || shape === null) return null;
	const anyShape = shape as Record<string, any>;
	if (typeof anyShape.x === "number" && typeof anyShape.y === "number") {
		return { xmin: anyShape.x, ymin: anyShape.y, xmax: anyShape.x, ymax: anyShape.y };
	}
	if (typeof anyShape.xmin === "number" && typeof anyShape.ymin === "number") {
		return { xmin: anyShape.xmin, ymin: anyShape.ymin,
			xmax: anyShape.xmax ?? anyShape.xmin, ymax: anyShape.ymax ?? anyShape.ymin };
	}
	const rings: number[][][] | undefined = anyShape.rings ?? anyShape.paths;
	if (rings?.length) {
		const xs = rings.flat().map((p) => Number(p[0]));
		const ys = rings.flat().map((p) => Number(p[1]));
		return { xmin: Math.min(...xs), ymin: Math.min(...ys), xmax: Math.max(...xs), ymax: Math.max(...ys) };
	}
	return null;
}

function featureBox(feature: DemoFeature): Box | null {
	return boxOfGeometry(feature.geometry ?? null);
}

function inBox(box: Box, outer: Box, distanceDeg: number): boolean {
	return box.xmax >= outer.xmin - distanceDeg && box.xmin <= outer.xmax + distanceDeg
		&& box.ymax >= outer.ymin - distanceDeg && box.ymin <= outer.ymax + distanceDeg;
}

// --- query --------------------------------------------------------------------------------------------

function statistic(values: number[], type: string): number {
	const sum = values.reduce((a, b) => a + b, 0);
	const mean = values.length ? sum / values.length : 0;
	switch (type) {
		case "count": return values.length;
		case "sum": return sum;
		case "avg": return mean;
		case "min": return values.length ? Math.min(...values) : 0;
		case "max": return values.length ? Math.max(...values) : 0;
		case "stddev": return values.length < 2 ? 0 : Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
		case "var": return values.length < 2 ? 0 : values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
		default: throw new DemoQueryError(`statistic '${type}' is not one the demo knows (count, sum, avg, min, max, stddev, var)`);
	}
}

function num(value: unknown): number {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
}

function sortRows(rows: DemoFeature[], orderBy: string | undefined): DemoFeature[] {
	if (!orderBy) return rows;
	const parts = orderBy.split(",").map((p) => p.trim()).filter(Boolean);
	const sorted = [...rows];
	sorted.sort((a, b) => {
		for (const part of parts) {
			const [field, dir] = part.split(/\s+/);
			const left = a.attributes[field];
			const right = b.attributes[field];
			if (left === right) continue;
			const sign = (dir ?? "ASC").toUpperCase() === "DESC" ? -1 : 1;
			if (left === null || left === undefined) return 1;
			if (right === null || right === undefined) return -1;
			if (typeof left === "number" && typeof right === "number") return (left - right) * sign;
			return String(left).localeCompare(String(right)) * sign;
		}
		return 0;
	});
	return sorted;
}

/** A layer query, with the parameters the layer tools actually send. */
export function queryLayer(layer: DemoLayer, params: Record<string, string>): unknown {
	const predicate = whereClause(params.where);
	let rows = layer.features.filter((f) => predicate(f.attributes));

	if (params.objectIds) {
		const ids = new Set(params.objectIds.split(",").map((v) => Number(v.trim())).filter((n) => Number.isFinite(n)));
		rows = rows.filter((f) => ids.has(Number(f.attributes.OBJECTID)));
	}
	const box = boxOfGeometry(params.geometry);
	if (box) {
		const distanceDeg = params.distance ? Number(params.distance) / 111_320 : 0;
		rows = rows.filter((f) => {
			const fb = featureBox(f);
			return fb ? inBox(fb, box, distanceDeg) : false;
		});
	}

	if (params.returnCountOnly === "true") return { count: rows.length };
	if (params.returnIdsOnly === "true") {
		return { objectIdFieldName: "OBJECTID", objectIds: rows.map((f) => Number(f.attributes.OBJECTID)) };
	}
	if (params.returnExtentOnly === "true") {
		const boxes = rows.map(featureBox).filter((b): b is Box => Boolean(b));
		const extent = boxes.length
			? { xmin: Math.min(...boxes.map((b) => b.xmin)), ymin: Math.min(...boxes.map((b) => b.ymin)),
				xmax: Math.max(...boxes.map((b) => b.xmax)), ymax: Math.max(...boxes.map((b) => b.ymax)) }
			: { xmin: 0, ymin: 0, xmax: 0, ymax: 0 };
		return { count: rows.length, extent: { ...extent, spatialReference: { wkid: 4326 } } };
	}

	if (params.outStatistics) {
		let stats: any[];
		try {
			stats = JSON.parse(params.outStatistics);
		} catch {
			throw new DemoQueryError("outStatistics is not JSON");
		}
		if (!Array.isArray(stats) || !stats.length) throw new DemoQueryError("outStatistics must be a non-empty array");
		const groupFields = (params.groupByFieldsForStatistics ?? "").split(",").map((f) => f.trim()).filter(Boolean);
		const groups = new Map<string, DemoFeature[]>();
		for (const row of rows) {
			const key = groupFields.map((f) => String(row.attributes[f] ?? "")).join("\u0000");
			const bucket = groups.get(key) ?? [];
			bucket.push(row);
			groups.set(key, bucket);
		}
		if (!groupFields.length && !groups.size) groups.set("", []);
		const features = [...groups.values()].map((bucket) => {
			const attributes: Record<string, unknown> = {};
			for (const field of groupFields) attributes[field] = bucket[0]?.attributes[field] ?? null;
			for (const stat of stats) {
				const outName = String(stat.outStatisticFieldName ?? `${stat.statisticType}_${stat.onStatisticField}`);
				attributes[outName] = statistic(bucket.map((row) => num(row.attributes[stat.onStatisticField])),
					String(stat.statisticType));
			}
			return { attributes };
		});
		return { displayFieldName: "", fields: layer.fields, features: sortRows(features, params.orderByFields) };
	}

	if (params.returnDistinctValues === "true") {
		const outFields = (params.outFields ?? "*").split(",").map((f) => f.trim()).filter(Boolean);
		const fields = outFields.includes("*") ? layer.fields.map((f) => f.name) : outFields;
		const seen = new Set<string>();
		const features: DemoFeature[] = [];
		for (const row of sortRows(rows, params.orderByFields)) {
			const attributes: Record<string, unknown> = {};
			for (const field of fields) attributes[field] = row.attributes[field] ?? null;
			const key = JSON.stringify(attributes);
			if (seen.has(key)) continue;
			seen.add(key);
			features.push({ attributes });
		}
		return { displayFieldName: "", fields: layer.fields, features };
	}

	const offset = Number(params.resultOffset ?? 0) || 0;
	const limit = params.resultRecordCount ? Number(params.resultRecordCount) : rows.length;
	const page = sortRows(rows, params.orderByFields).slice(offset, offset + Math.max(0, limit));
	const outFields = (params.outFields ?? "*").split(",").map((f) => f.trim()).filter(Boolean);
	const wantGeometry = params.returnGeometry === "true" || params.f === "geojson";

	const features = page.map((row) => {
		const attributes: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(row.attributes)) {
			if (outFields.includes("*") || outFields.includes(k)) attributes[k] = v;
		}
		return { attributes, ...(wantGeometry && row.geometry ? { geometry: row.geometry } : {}) };
	});

	if (params.f === "geojson") {
		return {
			type: "FeatureCollection",
			features: features.map((f) => ({ type: "Feature", properties: f.attributes,
				geometry: f.geometry ? (f.geometry.rings
					? { type: "Polygon", coordinates: f.geometry.rings }
					: { type: "Point", coordinates: [f.geometry.x, f.geometry.y] }) : null })),
		};
	}
	return {
		objectIdFieldName: "OBJECTID", uniqueIdField: { name: "OBJECTID", isSystemMaintained: true },
		globalIdFieldName: "", geometryType: layer.geometryType, spatialReference: { wkid: 4326 },
		fields: layer.fields, features, exceededTransferLimit: offset + page.length < rows.length,
	};
}

// --- search -------------------------------------------------------------------------------------------

function searchRow(item: DemoItem): Record<string, unknown> {
	return {
		id: item.id, title: item.title, type: item.type, owner: item.owner, access: item.access, url: item.url ?? null,
		snippet: item.snippet, description: item.description, tags: item.tags, typeKeywords: item.typeKeywords,
		created: item.created, modified: item.modified, numViews: item.numViews, size: item.size,
		protected: Boolean(item.protected), groupIds: item.groupIds ?? [],
	};
}

type Predicate = (item: DemoItem) => boolean;

function dateRange(value: string): { from: number; to: number } | null {
	const match = /^\[(\d+)\s+TO\s+(\d+)\]$/i.exec(value.trim());
	return match ? { from: Number(match[1]), to: Number(match[2]) } : null;
}

function termPredicate(term: string): Predicate {
	const text = term.trim();
	if (!text || text === "*") return () => true;
	const fieldMatch = /^([A-Za-z]+):(.*)$/.exec(text);
	if (fieldMatch) {
		const field = fieldMatch[1].toLowerCase();
		const raw = fieldMatch[2].trim();
		const unquoted = raw.replace(/^"|"$/g, "");
		if (field === "owner") return (i) => i.owner.toLowerCase() === unquoted.toLowerCase();
		if (field === "orgid") return (i) => DEMO_ORG_ID === unquoted;
		if (field === "access") return (i) => i.access === unquoted.toLowerCase();
		if (field === "type") return (i) => i.type.toLowerCase() === unquoted.toLowerCase();
		if (field === "tags") return (i) => i.tags.some((t) => t.toLowerCase() === unquoted.toLowerCase());
		if (field === "title") return (i) => i.title.toLowerCase().includes(unquoted.toLowerCase());
		if (field === "url") return (i) => String(i.url ?? "").toLowerCase() === unquoted.toLowerCase();
		if (field === "group") return (i) => (i.groupIds ?? []).includes(unquoted);
		if (field === "modified" || field === "created") {
			const range = dateRange(raw);
			if (!range) throw new DemoQueryError(`'${raw}' is not a date range the demo knows (write [from TO to])`);
			return (i) => {
				const value = field === "modified" ? i.modified : i.created;
				return value >= range.from && value <= range.to;
			};
		}
		throw new DemoQueryError(`search field '${field}' is not one the demo dataset indexes`);
	}
	const needle = text.replace(/^"|"$/g, "").toLowerCase();
	return (i) => [i.title, i.snippet, i.description, i.owner, i.type, ...i.tags].join(" ").toLowerCase().includes(needle);
}

/** Split on a joiner that is not inside parentheses or quotes. */
function splitTopLevel(text: string, joiner: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quote = false;
	let start = 0;
	const upper = text.toUpperCase();
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === "'") quote = !quote;
		else if (!quote && ch === "(") depth++;
		else if (!quote && ch === ")") depth--;
		else if (!quote && depth === 0 && upper.startsWith(joiner, i)) {
			parts.push(text.slice(start, i));
			i += joiner.length - 1;
			start = i + 1;
		}
	}
	parts.push(text.slice(start));
	return parts;
}

/** `a AND b`, `a OR b`, parentheses around OR groups: what portal_search builds, and not much more. */
function queryPredicate(query: string): Predicate {
	const strip = (value: string) => {
		let out = value.trim();
		while (out.startsWith("(") && out.endsWith(")")) out = out.slice(1, -1).trim();
		return out;
	};
	const text = strip(query);
	if (!text || text === "*") return () => true;
	const orParts = splitTopLevel(text, " OR ").map(strip).filter(Boolean);
	if (orParts.length > 1) {
		const predicates = orParts.map(queryPredicate);
		return (item) => predicates.some((p) => p(item));
	}
	const predicates = splitTopLevel(text, " AND ").map(strip).filter(Boolean).map(termPredicate);
	return (item) => predicates.every((p) => p(item));
}

function search(params: Record<string, string>): unknown {
	const predicate = queryPredicate(params.q ?? "*");
	const filterText = (params.filter ?? "").trim();
	const filterPredicate = filterText ? queryPredicate(filterText) : () => true;
	const rows = DEMO_ITEMS.filter((item) => predicate(item) && filterPredicate(item));

	const sortField = params.sortField || "modified";
	const direction = (params.sortOrder || "desc").toLowerCase() === "asc" ? 1 : -1;
	const key = (item: DemoItem) => (sortField === "title" ? item.title : sortField === "numViews" ? item.numViews
		: sortField === "created" ? item.created : item.modified);
	rows.sort((a, b) => {
		const left = key(a);
		const right = key(b);
		if (typeof left === "string" || typeof right === "string") return String(left).localeCompare(String(right)) * direction;
		return (Number(left) - Number(right)) * direction;
	});

	const total = rows.length;
	const start = Math.max(1, Number(params.start ?? 1) || 1);
	const count = Math.max(1, Number(params.num ?? 10) || 10);
	const page = rows.slice(start - 1, start - 1 + count);
	return { total, start, num: count, nextStart: start - 1 + page.length < total ? start + page.length : -1,
		results: page.map(searchRow), query: params.q ?? "*" };
}

// --- routing ------------------------------------------------------------------------------------------

function serviceOf(serviceUrl: string): { name: string; service: DemoService; layerId: number | null } | null {
	const match = /\/server\/rest\/services\/([^/]+)\/FeatureServer(?:\/(\d+))?$/.exec(serviceUrl.replace(/\/+$/, ""));
	if (!match) return null;
	const name = decodeURIComponent(match[1]);
	const service = DEMO_SERVICES[name];
	if (!service) return null;
	return { name, service, layerId: match[2] === undefined ? null : Number(match[2]) };
}

function serviceJson(name: string, service: DemoService): unknown {
	return {
		currentVersion: DEMO_VERSION, serviceDescription: service.description, name, description: service.description,
		copyrightText: "Sample data for the ArcGIS Web MCP demo", capabilities: service.capabilities,
		maxRecordCount: 2000, supportedQueryFormats: "JSON, geoJSON", spatialReference: { wkid: 4326 },
		layers: service.layers.map((l) => ({ id: l.id, name: l.name, parentLayerId: -1, defaultVisibility: true,
			subLayerIds: null, geometryType: l.geometryType, description: l.description })),
		tables: [],
	};
}

function layerJson(layer: DemoLayer): unknown {
	return {
		currentVersion: DEMO_VERSION, id: layer.id, name: layer.name, type: "Feature Layer",
		description: layer.description, geometryType: layer.geometryType, objectIdField: "OBJECTID",
		globalIdField: "", displayField: layer.fields[1]?.name ?? "OBJECTID",
		fields: layer.fields, capabilities: layer.capabilities, maxRecordCount: 2000,
		supportedQueryFormats: "JSON, geoJSON", spatialReference: { wkid: 4326 },
		extent: { xmin: -117.6, ymin: 33.88, xmax: -117.48, ymax: 33.95, spatialReference: { wkid: 4326 } },
		advancedQueryCapabilities: { supportsStatistics: true, supportsDistinct: true, supportsPagination: true,
			supportsQueryWithDistance: true, supportsReturningQueryExtent: true },
		drawingInfo: { renderer: { type: "simple", symbol: { type: "esriSFS", style: "esriSFSSolid",
			color: [120, 160, 200, 120], outline: { color: [80, 80, 80, 255], width: 1 } } } },
		relationships: [],
	};
}

function groupJson(group: (typeof DEMO_GROUPS)[number]): unknown {
	return { id: group.id, title: group.title, owner: group.owner, access: group.access, description: group.description,
		tags: group.tags, created: group.created, modified: group.created, isInvitationOnly: group.isInvitationOnly,
		isViewOnly: false, capabilities: group.access === "org" ? ["updateitemcontrol"] : [], snippet: group.description };
}

function portalSelf(): unknown {
	return {
		id: DEMO_ORG_ID, name: "Riverside County GIS (sample)", isPortal: true, portalName: "Riverside County GIS (sample)",
		currentVersion: DEMO_VERSION, fullVersion: "11.5.0", urlKey: "riverside", portalHost: DEMO_HOST,
		description: "A sample ArcGIS Enterprise portal for the ArcGIS Web MCP demo. No real organization is behind it.",
		defaultExtent: { xmin: -117.6, ymin: 33.88, xmax: -117.48, ymax: 33.95, spatialReference: { wkid: 4326 } },
		spatialReference: { wkid: 4326 }, units: "esriDecimalDegrees",
		helperServices: { geometry: { url: `${DEMO_PORTAL.replace(/\/portal$/, "")}/server/rest/services/Utilities/Geometry/GeometryServer` } },
		subscriptionInfo: { type: "Enterprise", state: "ACTIVE", expDate: Date.parse("2027-06-30T00:00:00Z") },
		user: {
			username: DEMO_USER, fullName: DEMO_USERS[DEMO_USER].fullName, role: DEMO_USERS[DEMO_USER].role,
			privileges: ["portal:user:createItem", "portal:publisher:publishFeatures", "portal:user:shareToPublic",
				"portal:user:viewOrgItems"],
			groups: DEMO_USERS[DEMO_USER].groups,
		},
	};
}

function communitySelf(): unknown {
	return {
		username: DEMO_USER, fullName: DEMO_USERS[DEMO_USER].fullName, role: DEMO_USERS[DEMO_USER].role,
		roleId: "org_publisher", userLicenseTypeId: "creatorUT", orgId: DEMO_ORG_ID,
		email: "demo.gis@example.invalid", created: Date.parse("2025-01-10T09:00:00Z"),
		privileges: ["portal:user:createItem", "portal:publisher:publishFeatures", "portal:user:shareToPublic",
			"portal:user:viewOrgItems"],
		groups: DEMO_USERS[DEMO_USER].groups, assignedCredits: -1, availableCredits: -1,
		storageUsage: 4_412_004, storageQuota: 5_368_709_120,
	};
}

function itemJson(item: DemoItem): unknown {
	return {
		id: item.id, owner: item.owner, title: item.title, type: item.type, typeKeywords: item.typeKeywords,
		description: item.description, tags: item.tags, snippet: item.snippet, url: item.url, access: item.access,
		created: item.created, modified: item.modified, size: item.size, numViews: item.numViews,
		protected: Boolean(item.protected), listed: true, culture: "en-us", serviceItemId: item.type === "Feature Service" ? item.id : undefined,
		groupIds: item.groupIds ?? [],
	};
}

/** One request answered from the dataset, or the demo's own refusal. */
export function routeDemo(path: string, params: Record<string, string>): Response {
	try {
		const sharing = /^\/portal\/sharing\/rest(\/.*)$/.exec(path);
		if (sharing) {
			const rest = sharing[1].replace(/\/+$/, "") || "/";
			if (rest === "/portals/self") return json(portalSelf());
			if (rest === "/community/self") return json(communitySelf());
			if (rest === "/info") return json({ currentVersion: DEMO_VERSION, owningSystemUrl: DEMO_PORTAL.replace(/\/portal$/, ""),
				authInfo: { isTokenBasedSecurity: true } });
			if (rest === "/search") return json(search(params));
			if (rest === "/community/groups") {
				const predicate = queryPredicate(params.q ?? "*");
				const rows = DEMO_GROUPS.filter((g) => predicate({ ...g, snippet: g.description, description: g.description,
					typeKeywords: [], numViews: 0, size: 0, id: g.id, title: g.title, owner: g.owner,
					access: g.access, tags: g.tags, created: g.created, modified: g.created } as unknown as DemoItem));
				return json({ total: rows.length, start: 1, num: rows.length, results: rows.map(groupJson) });
			}
			const groupMatch = /^\/community\/groups\/([0-9a-f]{32})(\/users)?$/.exec(rest);
			if (groupMatch) {
				const group = DEMO_GROUPS.find((g) => g.id === groupMatch[1]);
				if (!group) return json({ error: { code: 400, message: "Group does not exist or is inaccessible.", details: [] } });
				if (groupMatch[2]) {
					return json({ owner: group.owner, admins: [group.owner],
						users: group.members.filter((m) => m !== group.owner), total: group.members.length });
				}
				return json(groupJson(group));
			}
			const itemMatch = /^\/content\/items\/([0-9a-f]{32})(\/data|\/dependencies\/listDependentsTo|\/dependencies)?$/.exec(rest);
			if (itemMatch) {
				const item = DEMO_ITEMS.find((i) => i.id === itemMatch[1]);
				if (!item) return json({ error: { code: 400, message: "Item does not exist or is inaccessible.", details: [] } });
				if (itemMatch[2] === "/data") return json(item.data ?? {});
				if (itemMatch[2] === "/dependencies") return json({ list: [] });
				if (itemMatch[2] === "/dependencies/listDependentsTo") {
					const dependents = DEMO_ITEMS.filter((i) => i.id !== item.id && JSON.stringify(i.data ?? {}).includes(item.id));
					return json({ list: dependents.map((d) => ({ id: d.id, title: d.title, type: d.type, owner: d.owner })) });
				}
				return json(itemJson(item));
			}
			if (rest.startsWith("/content/users/")) return json({ folders: [], total: 0, username: DEMO_USER });
			return json({ error: { code: 404, message: `The demo dataset does not answer ${rest}.`, details: [] } });
		}

		const service = serviceOf(path);
		if (service) {
			if (service.layerId === null) return json(serviceJson(service.name, service.service));
			const layer = service.service.layers.find((l) => l.id === service.layerId);
			if (!layer) return json({ error: { code: 400, message: `No layer ${service.layerId} in ${service.name}.`, details: [] } });
			return json(layerJson(layer));
		}
		const query = /^(.*\/FeatureServer\/(\d+))\/query$/.exec(path);
		if (query) {
			const service = serviceOf(query[1]);
			const layer = service?.service.layers.find((l) => l.id === Number(query[2]));
			if (!layer) return json({ error: { code: 400, message: "No such layer.", details: [] } });
			return json(queryLayer(layer, params));
		}
		return json({ error: { code: 404, message: `The demo dataset does not answer ${path}.`, details: [] } });
	} catch (error) {
		if (error instanceof DemoQueryError) {
			return json({ error: { code: 400, message: `The demo dataset cannot answer this: ${error.message}`, details: [] } });
		}
		throw error;
	}
}

/** How many requests the demo answered, and the last few paths: the demo page shows them, nothing else uses them. */
export const demoStats = { requests: 0, recent: [] as string[] };

/**
 * The fetch a demo process runs on: it answers the dataset, refuses every other host, and never calls the real network.
 * Anything not on the demo host is refused before a path is looked at, so a URL built from a sample item's data cannot
 * reach out either.
 */
export const demoFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
	const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
	demoStats.requests++;
	demoStats.recent = [...demoStats.recent.slice(-9), url.pathname];
	if (url.hostname !== DEMO_HOST) {
		return json({ error: { code: 403, message: `The demo answers only ${DEMO_HOST}: it has no credentials and no network, `
			+ `so it cannot reach ${url.hostname}.` } }, 403);
	}
	const params: Record<string, string> = {};
	for (const [k, v] of url.searchParams.entries()) params[k] = v;
	const body = init?.body;
	if (typeof body === "string" && body) for (const [k, v] of new URLSearchParams(body).entries()) params[k] = v;
	return routeDemo(url.pathname, params);
};

/** Installs the demo fetch as the process's fetch and returns the function that puts the real one back. */
export function installDemoFetch(): () => void {
	const real = globalThis.fetch;
	globalThis.fetch = demoFetch;
	return () => { globalThis.fetch = real; };
}
