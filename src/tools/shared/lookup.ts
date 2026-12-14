/**
 * Lookups several tools share: item ids, the URLs content lives at, layers of a service, folders and groups.
 * Ids are preferred over titles everywhere, because titles are not unique.
 */
import { ArcGISError, sharingUrl } from "../../arcgis";
import type { Ctx } from "./context";

export const ID_RE = /^[0-9a-f]{32}$/i;
const LAYER_URL_RE = /\/(FeatureServer|MapServer)\/\d+\/?$/i;
const SERVICE_URL_RE = /\/(FeatureServer|MapServer)\/?$/i;
const ROOT_NAMES = new Set(["", "/", "root", "root folder", "home"]);

/** <portal>/sharing/rest */
export const base = (ctx: Ctx) => sharingUrl(ctx.props.portal);
/** <portal>/sharing/rest/content/users/<owner, default the signed-in user> */
export const userPath = (ctx: Ctx, owner?: string) => `${base(ctx)}/content/users/${encodeURIComponent(owner ?? ctx.props.username)}`;

/**
 * Refuses a URL that may not receive the token. What the portal reports about itself (its owning system and its
 * federated servers) is learned on the first refusal, so a federated portal's hosting server is trusted while a
 * stranger is still refused - with a message naming the host and the trusted ones.
 */
export async function requireAllowed(ctx: Ctx, url: string): Promise<void> {
	await ctx.ensureAllowed(url);
}

/**
 * An item read from this portal may point at a service on another host. That host is NOT trusted for the session: an
 * item's url is data, and any public item can name any host, so trusting it would send this session's token wherever
 * that item points. A federated portal's own servers are learned from /portals/self/servers, and a service on another
 * host is reached only when the user lists it in ARCGIS_EXTRA_HOSTS.
 */
export function trustItemHost(ctx: Ctx, item: any): void {
	// kept for its call sites and its doc: the item's host is deliberately not added to the allowlist
	void ctx;
	void item;
}

export function requireId(id: string): string {
	const clean = String(id ?? "").trim();
	if (!ID_RE.test(clean)) {
		throw new ArcGISError(`'${id}' is not an item id (32 hex characters). Titles are not unique: find the id with portal_search.`,
			"bad_argument");
	}
	return clean;
}

export async function getItem(ctx: Ctx, id: string) {
	const item = await ctx.request(`${base(ctx)}/content/items/${requireId(id)}`);
	trustItemHost(ctx, item);
	return item;
}

// --- services and layers -----------------------------------------------------------------------------

export async function serviceLayers(ctx: Ctx, serviceUrl: string) {
	await requireAllowed(ctx, serviceUrl);
	const svc = await ctx.request(serviceUrl.replace(/\/+$/, ""));
	const root = serviceUrl.replace(/\/+$/, "");
	const layers = (svc.layers ?? []).map((l: any) => ({ kind: "layer", id: l.id, name: l.name,
		geometryType: l.geometryType ?? null, url: `${root}/${l.id}` }));
	const tables = (svc.tables ?? []).map((t: any) => ({ kind: "table", id: t.id, name: t.name, geometryType: null,
		url: `${root}/${t.id}` }));
	return { service: svc, candidates: [...layers, ...tables] };
}

/**
 * Which layer a target + layer argument points at. A number is a layer ID first; only when no layer has that id is it
 * read as a position, and then the result says so: the two are different numbers on any service whose ids skip, and a
 * silent position lookup would edit or read the wrong layer.
 */
export type LayerResolution = { url: string; id: number | null; matched: "url" | "id" | "position" | "name";
	warning: string | null };

export async function resolveLayer(ctx: Ctx, target: string, layer: number | string = 0): Promise<LayerResolution> {
	const t = String(target ?? "").trim();
	if (LAYER_URL_RE.test(t)) {
		await requireAllowed(ctx, t);
		const clean = t.replace(/\/+$/, "");
		const last = Number(clean.split("/").pop());
		return { url: clean, id: Number.isFinite(last) ? last : null, matched: "url", warning: null };
	}
	let serviceUrl: string;
	if (SERVICE_URL_RE.test(t)) {
		serviceUrl = t;
	} else if (ID_RE.test(t)) {
		const it = await ctx.request(`${base(ctx)}/content/items/${t}`);
		if (!it.url) throw new ArcGISError(`Item ${t} (${it.type}) has no service URL.`, "bad_argument");
		trustItemHost(ctx, it);
		serviceUrl = it.url;
	} else {
		throw new ArcGISError("target must be an item id or a .../FeatureServer[/N] URL.", "bad_argument");
	}
	const { candidates } = await serviceLayers(ctx, serviceUrl);
	if (!candidates.length) throw new ArcGISError("The service has no layers or tables.", "bad_argument");
	if (typeof layer === "number" || /^\d+$/.test(String(layer))) {
		const wanted = Number(layer);
		const byId = candidates.find((c) => Number(c.id) === wanted);
		if (byId) return { url: byId.url, id: byId.id, matched: "id", warning: null };
		const byPosition = candidates[wanted];
		if (!byPosition) {
			throw new ArcGISError(`layer ${wanted} is not a layer id in this service, and it has no layer at position `
				+ `${wanted} either. Layer ids here: ${candidates.map((c) => c.id).join(", ")} (`
				+ `${candidates.map((c) => c.name).join(", ")}).`, "bad_argument");
		}
		return { url: byPosition.url, id: byPosition.id, matched: "position",
			warning: `layer ${wanted} is not a layer id in this service: it was read as position ${wanted}, which is `
				+ `layer id ${byPosition.id} ("${byPosition.name}"). Pass layer: ${byPosition.id}, or the full layer URL `
				+ `${byPosition.url}, to be unambiguous.` };
	}
	const named = candidates.find((c) => String(c.name).toLowerCase() === String(layer).toLowerCase());
	if (!named) throw new ArcGISError(`No layer named '${layer}'.`, "bad_argument");
	return { url: named.url, id: named.id, matched: "name", warning: null };
}

/** The layer URL alone, for the tools that do not report the resolution. */
export async function resolveLayerUrl(ctx: Ctx, target: string, layer: number | string = 0): Promise<string> {
	return (await resolveLayer(ctx, target, layer)).url;
}

/** The fields that carry a position fallback into a result and into a confirm preview: the id AND the URL. */
export function layerNote(res: LayerResolution): Record<string, unknown> {
	if (!res.warning) return {};
	return { layer: { id: res.id, url: res.url }, layer_warning: res.warning };
}

/**
 * Runs a layer tool's body and makes sure the resolution is visible: on the result it returns, and on a
 * confirm_required preview, where a wrong layer is what the user is being asked to approve.
 */
export async function noteLayer<T>(res: LayerResolution, body: () => Promise<T>): Promise<T> {
	const note = layerNote(res);
	try {
		const out = await body();
		return res.warning && out && typeof out === "object" && !Array.isArray(out)
			? { ...(out as Record<string, unknown>), ...note } as T : out;
	} catch (e) {
		const preview = (e as { preview?: Record<string, unknown> }).preview;
		if (res.warning && preview && typeof preview === "object") (e as { preview?: unknown }).preview = { ...preview, ...note };
		throw e;
	}
}

/** .../FeatureServer/3 -> .../FeatureServer */
export function serviceOf(layerUrl: string): string {
	return layerUrl.replace(/\/\d+\/?$/, "");
}

export function isHosted(url: string): boolean {
	return /services\d*\.arcgis\.com/i.test(url) || /\/Hosted\//i.test(url);
}

// --- folders -------------------------------------------------------------------------------------------

export async function listFolders(ctx: Ctx): Promise<{ id: string; title: string }[]> {
	const res = await ctx.request(userPath(ctx), { num: 1 });
	return (res.folders ?? []).map((f: any) => ({ id: f.id, title: f.title }));
}

/** Folder by id or exact title (case-insensitive); null/"root" = the root folder. */
export async function resolveFolder(ctx: Ctx, ref: string | null | undefined, create = false): Promise<string | null> {
	const name = String(ref ?? "").trim();
	if (ROOT_NAMES.has(name.toLowerCase())) return null;
	const folders = await listFolders(ctx);
	const hit = folders.find((f) => f.id === name) ?? folders.find((f) => f.title.toLowerCase() === name.toLowerCase());
	if (hit) return hit.id;
	if (!create) throw new ArcGISError(`Folder '${name}' not found (portal_folders action=list shows them).`, "not_found");
	const res = await ctx.request(`${userPath(ctx)}/createFolder`, { title: name });
	return res.folder?.id ?? null;
}

// --- groups --------------------------------------------------------------------------------------------

export async function resolveGroupId(ctx: Ctx, ref: string): Promise<{ id: string; title: string }> {
	const clean = String(ref).trim();
	if (ID_RE.test(clean)) {
		const g = await ctx.request(`${base(ctx)}/community/groups/${clean}`);
		return { id: g.id, title: g.title };
	}
	const res = await ctx.request(`${base(ctx)}/community/groups`, { q: `title:"${clean}"`, num: 100 });
	const exact = (res.results ?? []).filter((g: any) => String(g.title).toLowerCase() === clean.toLowerCase());
	if (exact.length > 1) {
		throw new ArcGISError(`Group '${ref}' is ambiguous (${exact.length} groups share that title) - use its id: `
			+ exact.slice(0, 5).map((g: any) => `${g.id} (owner ${g.owner})`).join(", "), "ambiguous");
	}
	if (!exact.length) throw new ArcGISError(`Group '${ref}' not found.`, "not_found");
	return { id: exact[0].id, title: exact[0].title };
}
