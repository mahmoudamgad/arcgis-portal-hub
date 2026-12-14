/**
 * What a field map needs beyond its forms: offline behaviour, feature search, geofences and offline map areas.
 * Sources, all read in 2026-12:
 * - applicationProperties.offline {editableLayers {download, sync}, readonlyLayers {downloadAttachments},
 *   offlinebasemap {referenceBasemapName}} with the values the web map specification allows; 116 of 382 public field
 *   maps carry it, almost always as featuresAndAttachments / syncFeaturesAndAttachments / true.
 * - applicationProperties.viewing.search {enabled, disablePlaceFinder, hintText, layers [{id, field {name, type,
 *   exactMatch}}]}: the form 155 layer entries of 92 public maps have (and Esri's field-maps-scripts write).
 * - geotriggersInfo.geotriggers[]: every geofence read (9, made in Field Maps Designer) is {type "fence", name,
 *   feed {type "deviceLocation"}, feedAccuracyMode "useGeometry", enterExitRule
 *   "enterContainsAndExitDoesNotIntersect", fenceNotificationRule "enterOrExit", fenceParameters {type "features",
 *   fenceSource {type "featureLayer", layerId}, filter {}, bufferDistance}, notificationOptions {expressionInfo
 *   {expression, returnType "string"}, requestedActions ["showMessage"]}}, the Arcade returning {message, actions}
 *   with actions chosen by $fencenotificationtype. Location-sharing geofences are left to the Designer: the action
 *   that stops tracking is not in the specification or in any map read.
 * - Item keywords: Offline / OfflineDisabled, FieldMapsDisabled ("Use in Field Maps" off), as Esri's scripts set them.
 * - Map areas follow the ArcGIS API for Python (arcgis-mapping 5.1.0, OfflineMapAreaManager._create) and the
 *   packaging REST reference: CreateMapArea (a job on helperServices.packaging), then the Map Area item's text
 *   {mapAreas {...}} and properties {status, extent, area}, then SetupMapArea (a second job, which makes the
 *   packages). Map Area items read from ArcGIS Online have exactly that text and those properties.
 *   Run against ArcGIS Online (2026-12): CreateMapArea answers in seconds and itself writes properties {status
 *   "processing", extent}; SetupMapArea packages the feature layers either way, but the basemap only when tileServices
 *   names each tiled layer with its levels (with none it fails: "EstimateExportTileLevels failed"), and it sets
 *   properties.status to "complete" or "failed" when it ends. So the levels are always worked out here.
 */
import { ArcGISError, hostAllowed } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { updateItem } from "../shared/items";
import { pollJob } from "../shared/jobs";
import { base, requireAllowed } from "../shared/lookup";
import { mercator } from "./storymap";

const bad = (message: string) => new ArcGISError(message, "bad_argument");
const oneOf = <T extends string>(value: unknown, allowed: Record<string, T>, what: string, fallback: T): T => {
	if (value === undefined || value === null) return fallback;
	const hit = allowed[String(value)];
	if (!hit) throw bad(`${what} must be ${Object.keys(allowed).join(" | ")}.`);
	return hit;
};

// --- offline behaviour ---------------------------------------------------------------------------------------------

const DOWNLOAD = { features_and_attachments: "featuresAndAttachments", features: "features", none: "none" } as const;
const SYNC = { features_and_attachments: "syncFeaturesAndAttachments", features_upload_attachments: "syncFeaturesUploadAttachments",
	upload_only: "uploadFeaturesAndAttachments" } as const;

/** options.offline as an object -> the map's applicationProperties.offline (what is already there and not named is kept). */
export function offlineSettings(spec: Record<string, unknown>, existing: Record<string, unknown> = {}) {
	const out: Record<string, unknown> = { ...existing,
		editableLayers: { download: oneOf(spec.download, DOWNLOAD, "options.offline.download", "featuresAndAttachments"),
			sync: oneOf(spec.sync, SYNC, "options.offline.sync", "syncFeaturesAndAttachments") },
		readonlyLayers: { downloadAttachments: spec.readonly_attachments !== false } };
	if (spec.device_basemap !== undefined) {
		const name = String(spec.device_basemap).trim();
		if (!/^[^\\/]+\.(tpk|tpkx|vtpk)$/i.test(name)) throw bad("options.offline.device_basemap is a tile package's file name on the device, e.g. City.tpkx.");
		out.offlinebasemap = { referenceBasemapName: name };
	}
	return out;
}

// --- layers of the map -------------------------------------------------------------------------------------------

export type MapLayer = { op: any; info: any };
/** A feature layer of the map by title, id or position among its feature layers. */
export function findMapLayer(layers: MapLayer[], ref: unknown, what: string): MapLayer {
	if (typeof ref === "number" || /^\d+$/.test(String(ref))) {
		const hit = layers[Number(ref)];
		if (hit) return hit;
	}
	const key = String(ref ?? "").toLowerCase();
	const hit = layers.find((l) => [l.op.title, l.op.id].map((v) => String(v ?? "").toLowerCase()).includes(key));
	if (!hit) throw bad(`${what}: the map has no feature layer '${ref}' (it has ${layers.map((l) => l.op.title).join(", ")}).`);
	return hit;
}
const fieldNamed = (info: any, name: unknown) => (info.fields ?? []).find((f: any) => String(f.name).toLowerCase() === String(name).toLowerCase());

// --- feature search ----------------------------------------------------------------------------------------------

const SEARCHABLE = new Set(["esriFieldTypeString", "esriFieldTypeInteger", "esriFieldTypeSmallInteger"]);
export type SearchSpec = { hint?: string; places?: boolean; layers?: { layer: string | number; field: string; exact?: boolean }[] };

/** Feature search: which layers are searched, by which field. Field Maps searches text and whole numbers, not coded fields. */
export function searchSettings(spec: SearchSpec, layers: MapLayer[]) {
	const entries = (spec.layers ?? []).map((s, i) => {
		const l = findMapLayer(layers, s.layer, `options.search.layers[${i}]`);
		const f = fieldNamed(l.info, s.field);
		if (!f) throw bad(`options.search.layers[${i}]: '${l.op.title}' has no field '${s.field}'.`);
		if (!SEARCHABLE.has(f.type) || f.domain?.codedValues) {
			throw bad(`options.search.layers[${i}]: ${f.name} cannot be searched: Field Maps searches text and whole-number fields without a coded domain.`);
		}
		// whole numbers are matched exactly; text matches what it starts with unless exact is asked for
		return { field: { exactMatch: f.type === "esriFieldTypeString" ? s.exact === true : true, name: f.name, type: f.type }, id: l.op.id };
	});
	return { enabled: true, disablePlaceFinder: spec.places === false, hintText: String(spec.hint ?? "Place or Address").slice(0, 80), layers: entries };
}

// --- geofences ---------------------------------------------------------------------------------------------------

export type GeofenceSpec = { name: string; layer: string | number; message: string; on?: "enter" | "exit" | "both"; buffer?: number };

/** "Entering {NAME}" -> the Arcade the Designer writes: a template literal reading the fence feature's fields. */
export function geofenceExpression(message: string, info: any, on: NonNullable<GeofenceSpec["on"]>, what: string): string {
	const text = String(message ?? "").trim();
	if (!text) throw bad(`${what}: message is required (the alert the mobile worker sees).`);
	const literal = text.replace(/[`\\]/g, "").replace(/\$\{/g, "{").replace(/\{([^{}]+)\}/g, (_m, name: string) => {
		const f = fieldNamed(info, name.trim());
		if (!f) throw bad(`${what}: message names {${name}}, which is not a field of '${info.name}'.`);
		return `\${$fencefeature['${f.name}']}`;
	});
	const actions = on === "both" ? "[ 'showMessage' ]" : `IIF($fencenotificationtype == '${on === "exit" ? "exited" : "entered"}', [ 'showMessage' ], [])`;
	return `{\n  'message': \`${literal}\`,\n  'actions': ${actions}\n}`;
}

/** A location alert: a message when the device enters or leaves the features of a layer of the map. */
export function geofence(spec: GeofenceSpec, layers: MapLayer[], index: number) {
	const what = `options.geofences[${index}]`;
	const name = String(spec.name ?? "").trim();
	if (!name) throw bad(`${what}: name is required.`);
	const l = findMapLayer(layers, spec.layer, what);
	if (l.op.layerType === "SubtypeGroupLayer") throw bad(`${what}: subtype group layers cannot be geofences.`);
	const on = spec.on ?? "enter";
	if (!["enter", "exit", "both"].includes(on)) throw bad(`${what}: on must be enter | exit | both.`);
	const polygon = l.info.geometryType === "esriGeometryPolygon";
	const buffer = spec.buffer === undefined ? 0 : Number(spec.buffer);
	if (!(buffer >= 0 && Number.isFinite(buffer))) throw bad(`${what}: buffer is a distance in meters.`);
	if (!polygon && !(buffer > 0)) throw bad(`${what}: '${l.op.title}' is a point or line layer, so the geofence needs a buffer (meters around each feature).`);
	return { type: "fence", enterExitRule: "enterContainsAndExitDoesNotIntersect", feed: { type: "deviceLocation" }, feedAccuracyMode: "useGeometry",
		fenceNotificationRule: "enterOrExit",
		fenceParameters: { fenceSource: { layerId: l.op.id, type: "featureLayer" }, filter: {}, bufferDistance: buffer, type: "features" }, name,
		notificationOptions: { expressionInfo: { expression: geofenceExpression(spec.message, l.info, on, what), returnType: "string" },
			requestedActions: ["showMessage"] } };
}

// --- offline map areas -------------------------------------------------------------------------------------------

export const MAX_AREAS_PER_MAP = 16; // the packaging service's own limit
export const MAX_AREAS_PER_CALL = 3; // each one is two jobs and a dozen requests
const CREATE_WAIT_MS = 15_000; // making the area item is quick
const PACKAGING_WAIT_MS = 30_000; // making its packages is not: all the areas of a call share this wait
export type AreaSpec = { name: string; extent?: number[]; bookmark?: string; polygon?: number[][]; max_scale?: number };
const WEB_MERCATOR = { latestWkid: 3857, wkid: 102100 };

/**
 * The area as the CreateMapArea task takes it, in the map's own coordinate system (the task fails otherwise): a
 * bookmark of the map by name, a box, or a polygon, the last two given in longitude/latitude.
 */
export function areaOf(spec: AreaSpec, data: any, index: number): { areaType: "BOOKMARK" | "ENVELOPE" | "POLYGON"; area: Record<string, unknown>; extent: unknown } {
	const what = `options.areas[${index}]`;
	const given = (["bookmark", "extent", "polygon"] as const).filter((k) => spec[k] !== undefined);
	if (given.length !== 1) throw bad(`${what}: give exactly one of bookmark (a bookmark of the map), extent [xmin, ymin, xmax, ymax] or polygon [[lon, lat], ...].`);
	if (given[0] === "bookmark") {
		const mark = (data.bookmarks ?? []).find((b: any) => String(b.name).toLowerCase() === String(spec.bookmark).toLowerCase());
		if (!mark) throw bad(`${what}: the map has no bookmark '${spec.bookmark}'${(data.bookmarks ?? []).length ? ` (it has ${data.bookmarks.map((b: any) => b.name).join(", ")})` : ""}.`);
		return { areaType: "BOOKMARK", area: { name: mark.name }, extent: mark.extent ?? mark.viewpoint?.targetGeometry ?? null };
	}
	const wkid = Number(data.spatialReference?.latestWkid ?? data.spatialReference?.wkid);
	const mercatorMap = wkid === 3857 || wkid === 102100;
	if (!mercatorMap && wkid !== 4326) {
		throw bad(`${what}: the map is in coordinate system ${wkid || "unknown"}; an area by extent or polygon needs a Web Mercator or WGS84 map. Use a bookmark of the map.`);
	}
	const point = (lon: unknown, lat: unknown): [number, number] => {
		const [x, y] = [Number(lon), Number(lat)];
		if (!(Math.abs(x) <= 180 && Math.abs(y) <= 90)) throw bad(`${what}: coordinates are longitude, latitude (e.g. 31.24, 30.04).`);
		return mercatorMap ? mercator(x, y) : [x, y];
	};
	const spatialReference = mercatorMap ? WEB_MERCATOR : { wkid: 4326 };
	if (given[0] === "extent") {
		const e = spec.extent!;
		if (!Array.isArray(e) || e.length !== 4) throw bad(`${what}: extent is [xmin, ymin, xmax, ymax] in longitude/latitude.`);
		const [x1, y1] = point(Math.min(e[0], e[2]), Math.min(e[1], e[3]));
		const [x2, y2] = point(Math.max(e[0], e[2]), Math.max(e[1], e[3]));
		if (!(x2 > x1 && y2 > y1)) throw bad(`${what}: the extent has no area.`);
		const area = { spatialReference, xmin: x1, ymin: y1, xmax: x2, ymax: y2 };
		return { areaType: "ENVELOPE", area, extent: area };
	}
	const ring = (spec.polygon ?? []).map((p) => point(p?.[0], p?.[1]));
	if (ring.length < 3) throw bad(`${what}: polygon needs at least three [lon, lat] corners.`);
	if (ring[0][0] !== ring.at(-1)![0] || ring[0][1] !== ring.at(-1)![1]) ring.push([...ring[0]] as [number, number]);
	const xs = ring.map((p) => p[0]);
	const ys = ring.map((p) => p[1]);
	return { areaType: "POLYGON", area: { spatialReference, rings: [ring] },
		extent: { spatialReference, xmin: Math.min(...xs), ymin: Math.min(...ys), xmax: Math.max(...xs), ymax: Math.max(...ys) } };
}

// --- basemap tiles of an area ------------------------------------------------------------------------------------

const TILED = new Set(["ArcGISTiledMapServiceLayer", "VectorTileLayer"]);
const TILE_PIXELS = 256;
/** A package of more tiles than this is slow to make and to download; the export service itself stops at 100,000. */
export const MAX_TILES = 30_000;
const DEEPEST_DEFAULT_LEVEL = 19; // buildings; deeper only when max_scale asks for it
type Lod = { level: number; scale: number; resolution: number };
type Box = { xmin: number; ymin: number; xmax: number; ymax: number };

/**
 * The tile levels packaged for an area: from the whole-world level down to max_scale when it is given, otherwise as
 * deep as the area allows before the package passes MAX_TILES (a street-level package of a city block, a
 * neighbourhood-level one of a whole city).
 */
export function tileLevels(lods: Lod[], box: Box | null, maxScale?: number): { levels: number[]; tiles: number; minScale: number; maxScale: number } {
	const sorted = [...lods].filter((l) => Number.isFinite(l.level) && l.scale > 0).sort((a, b) => a.level - b.level);
	if (!sorted.length) return { levels: [], tiles: 0, minScale: 0, maxScale: 0 };
	const tilesAt = (l: Lod) => (box && l.resolution > 0
		? (Math.ceil((box.xmax - box.xmin) / (TILE_PIXELS * l.resolution)) + 1) * (Math.ceil((box.ymax - box.ymin) / (TILE_PIXELS * l.resolution)) + 1) : 1);
	const levels: Lod[] = [];
	let tiles = 0;
	for (const l of sorted) {
		const count = tilesAt(l);
		// a scale is asked for: every level down to it; none: stop before the package gets too big
		if (maxScale ? l.scale < maxScale * 0.999 : (levels.length > 0 && (tiles + count > MAX_TILES || l.level > DEEPEST_DEFAULT_LEVEL))) break;
		levels.push(l);
		tiles += count;
	}
	return { levels: levels.map((l) => l.level), tiles, minScale: levels[0].scale, maxScale: levels.at(-1)!.scale };
}

/** The map's tiled layers (basemap and operational), each with the levels its tiling scheme has. A layer whose scheme cannot be read is left to the service. */
export async function tiledLayers(ctx: Ctx, data: any): Promise<{ url: string; lods: Lod[] }[]> {
	const all = [...((data.baseMap?.baseMapLayers ?? []) as any[]), ...((data.operationalLayers ?? []) as any[])].filter((l) => TILED.has(l.layerType));
	const out: { url: string; lods: Lod[] }[] = [];
	for (const l of all) {
		try {
			let url: string | undefined = l.url;
			if (!url) {
				// a vector tile layer named by its style: the style's item points at the service
				const id = /[0-9a-f]{32}/i.exec(String(l.styleUrl ?? l.itemId ?? ""))?.[0];
				if (id) url = (await ctx.request(`${base(ctx)}/content/items/${id}`)).url;
			}
			if (!url) continue;
			url = url.replace(/\/+$/, "");
			let lods: Lod[] | undefined = l.resourceInfo?.tileInfo?.lods;
			if (!lods?.length) {
				// Esri's basemaps are public and not on the portal's hosts: they are read without the token
				const own = ctx.hosts.allows(url) || await ctx.ensureAllowed(url).then(() => true, () => false);
				const info = own ? await ctx.request(url) : await ctx.publicGet!(url);
				lods = info.tileInfo?.lods;
			}
			if (lods?.length) out.push({ url, lods });
		} catch { /* this layer's levels are left to the packaging service */ }
	}
	return out;
}

const JOB_STATE: Record<string, string> = { esriJobSucceeded: "completed", esriJobFailed: "failed", esriJobTimedOut: "failed", esriJobCancelled: "failed" };
/** One look at a geoprocessing job, in the words pollJob understands. */
async function jobState(ctx: Ctx, jobUrl: string) {
	const job = await ctx.request(jobUrl, { returnMessages: true });
	const failure = (job.messages ?? []).filter((m: any) => /error/i.test(String(m.type))).map((m: any) => m.description).join("; ");
	return { job, status: JOB_STATE[job.jobStatus] ?? "processing", statusMessage: failure || job.jobStatus };
}
async function jobResult(ctx: Ctx, jobUrl: string, job: any, name: string) {
	const path = job.results?.[name]?.paramUrl ?? `results/${name}`;
	return (await ctx.request(`${jobUrl}/${path}`)).value;
}

/** The map's offline areas (Map2Area) with what the service says of each. */
export async function listMapAreas(ctx: Ctx, mapId: string) {
	const res = await ctx.request(`${base(ctx)}/content/items/${mapId}/relatedItems`, { relationshipType: "Map2Area", direction: "forward", num: 100 });
	return ((res.relatedItems ?? []) as any[]).map((a) => ({ id: a.id as string, title: a.title as string, status: (a.properties?.status ?? null) as string | null }));
}

/**
 * Creates offline map areas the way the ArcGIS API for Python does. The packages (the layers' data and the basemap
 * tiles for the area) are made by the second job, which can take minutes: this waits while the call's time and
 * requests allow, then answers with the job to look at.
 */
export async function createMapAreas(ctx: Ctx, map: any, data: any, self: any, specs: AreaSpec[], existing: { title: string }[]) {
	if (!Array.isArray(specs) || !specs.length) throw bad("options.areas is a list of areas: [{name, bookmark | extent | polygon}].");
	if (specs.length > MAX_AREAS_PER_CALL) throw new ArcGISError(`At most ${MAX_AREAS_PER_CALL} map areas per call (each one is two packaging jobs).`, "too_many");
	if (existing.length + specs.length > MAX_AREAS_PER_MAP) {
		throw new ArcGISError(`A map can have ${MAX_AREAS_PER_MAP} offline areas; this one has ${existing.length}.`, "too_many");
	}
	const packaging = String(self.helperServices?.packaging?.url ?? "").replace(/\/+$/, "");
	if (!packaging) throw new ArcGISError("Your portal has no packaging service (helperServices.packaging), which makes offline areas.", "not_found");
	await requireAllowed(ctx, packaging);
	const areas = specs.map((s, i) => {
		const name = String(s.name ?? "").trim();
		if (!name) throw bad(`options.areas[${i}]: name is required.`);
		if (existing.some((e) => e.title.toLowerCase() === name.toLowerCase())) throw bad(`options.areas[${i}]: the map already has an area named '${name}'.`);
		const area = areaOf(s, data, i);
		if (ctx.props.isPortal && area.areaType === "POLYGON") throw bad(`options.areas[${i}]: on ArcGIS Enterprise an area is an extent or a bookmark.`);
		const maxScale = s.max_scale === undefined ? undefined : Number(s.max_scale);
		if (maxScale !== undefined && !(maxScale >= 50 && maxScale <= 600_000_000)) throw bad(`options.areas[${i}]: max_scale is a map scale such as 2257 (buildings) or 72224 (a city).`);
		return { name, max_scale: maxScale, ...area };
	});

	// the tiling scheme of each tiled layer is read once for the call
	const tiled = await tiledLayers(ctx, data);
	const out: any[] = [];
	const setups: { entry: any; url: string }[] = [];
	for (const a of areas) {
		// ArcGIS Online takes areaType + area; Enterprise takes the older extent / bookmark
		const where = ctx.props.isPortal ? (a.areaType === "BOOKMARK" ? { bookmark: a.area.name } : { extent: a.area }) : { areaType: a.areaType, area: a.area };
		const started = await ctx.request(`${packaging}/CreateMapArea/submitJob`, { mapItemId: map.id, ...where, outputName: { title: a.name } });
		if (!started.jobId) throw new ArcGISError(`The map area '${a.name}' did not start: ${JSON.stringify(started).slice(0, 200)}`, "area_failed");
		const createUrl = `${packaging}/CreateMapArea/jobs/${started.jobId}`;
		let job: any = null;
		const status = await pollJob(ctx, { what: `Creating the map area '${a.name}'`, reserve: 6, failed: "area_failed", maxMs: CREATE_WAIT_MS,
			check: async () => { const s = await jobState(ctx, createUrl); job = s.job; return s; } });
		if (status !== "completed") {
			out.push({ name: a.name, status: `still ${status}: the area item is not made yet`, job: createUrl });
			continue;
		}
		const areaId = String(await jobResult(ctx, createUrl, job, "mapAreaItemId"));
		const item = await ctx.request(`${base(ctx)}/content/items/${areaId}`);
		// the levels of every tiled layer for this area: its own extent if the caller gave one, else what the service wrote
		const box = (a.extent ?? item.properties?.extent ?? null) as Box | null;
		const tiles = tiled.map((t) => ({ url: t.url, ...tileLevels(t.lods, box && Number.isFinite(box.xmin) ? box : null, a.max_scale) })).filter((t) => t.levels.length);
		const scale = tiles.length ? { minScale: Math.max(...tiles.map((t) => t.minScale)), maxScale: Math.min(...tiles.map((t) => t.maxScale)) }
			: { minScale: null, maxScale: null };
		// what the Map Area item carries: its tile scale and refresh settings as text, its state and extent as properties
		await updateItem(ctx, areaId, { title: a.name, snippet: `Offline area of ${map.title}`, typeKeywords: "Map, Map Area", clearEmptyFields: true,
			text: JSON.stringify({ mapAreas: { mapAreaTileScale: scale, mapAreaRefreshParams: { type: "never" },
				mapAreasScheduledUpdatesEnabled: false } }),
			properties: { status: "processing", ...(item.properties ?? {}), ...(a.extent && !item.properties?.extent ? { extent: a.extent } : {}),
				...(a.areaType !== "BOOKMARK" && !item.properties?.area ? { area: a.area } : {}) } }, item.owner);
		const setup = await ctx.request(`${packaging}/SetupMapArea/submitJob`, { mapAreaItemId: areaId, mapLayersToIgnore: [],
			tileServices: tiles.map((t) => ({ url: t.url, levels: t.levels.join(",") })) });
		const entry: any = { name: a.name, area_item_id: areaId, from: a.areaType.toLowerCase(),
			...(tiles.length ? { basemap_detail: { down_to_scale: Math.round(scale.maxScale!), tiles: Math.max(...tiles.map((t) => t.tiles)) } } : {}) };
		out.push(entry);
		if (!setup.jobId) { entry.status = `packaging did not start: ${JSON.stringify(setup).slice(0, 160)}`; continue; }
		setups.push({ entry, url: `${packaging}/SetupMapArea/jobs/${setup.jobId}` });
	}
	// the packaging jobs run side by side on the server: each is looked at in turn while there is time
	for (const s of setups) {
		let job: any = null;
		let status = "processing";
		try {
			status = await pollJob(ctx, { what: `Packaging '${s.entry.name}'`, reserve: 2 + setups.length, failed: "area_failed",
				maxMs: PACKAGING_WAIT_MS / setups.length,
				check: async () => { const st = await jobState(ctx, s.url); job = st.job; return st; } });
		} catch (e) {
			s.entry.status = e instanceof Error ? e.message : String(e);
			continue;
		}
		if (status !== "completed") {
			Object.assign(s.entry, { status: "packaging (it can take minutes)", job: s.url, check: "portal_rest GET job: jobStatus esriJobSucceeded means the packages are ready" });
			continue;
		}
		// a layer that could not be packaged is reported inside a job that succeeded
		const packages: any[] = (await jobResult(ctx, s.url, job, "packages")) ?? [];
		const failed = packages.filter((p) => p.error).map((p) => ({ layer: p.source, error: p.error }));
		Object.assign(s.entry, { status: failed.length ? "packaged with errors" : "packaged", packages: packages.filter((p) => p.itemId).length,
			...(failed.length ? { failed } : {}) });
	}
	return out;
}
