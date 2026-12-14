/**
 * portal_publish: a hosted feature layer from CSV text, GeoJSON text, a public https URL, or an uploaded item.
 * Verified on ArcGIS Online: a CSV added as `text` cannot be analyzed or published, so it is uploaded as a
 * multipart file; publishing returns a job that is polled until it completes.
 */
import { ArcGISError, REQUEST_TIMEOUT_MS, withTimeout } from "../../arcgis";
import { cleanup, type Ctx } from "../shared/context";
import { itemCard } from "../shared/format";
import { pollJob, stillRunning } from "../shared/jobs";
import { base, getItem, resolveFolder, userPath } from "../shared/lookup";
import { adminUrl } from "../../arcgis";
import { serviceOf } from "../shared/lookup";
import { audit, GEOCODE_CREDITS_EACH, MAX_DOWNLOAD_BYTES, MAX_UPLOAD_CHARS, requireConfirm } from "../shared/safety";

export type PublishArgs = {
	title: string;
	csv_text?: string;
	geojson_text?: string;
	url?: string;
	item_id?: string;
	folder?: string;
	tags?: string[];
	snippet?: string;
	latitude_field?: string;
	longitude_field?: string;
	address_fields?: Record<string, string>;
	wait?: boolean;
	confirm?: boolean;
	/** Publish over the existing service of this name instead of creating a new one. */
	overwrite?: boolean;
	service_name?: string;
};

export function serviceName(title: string): string {
	return title.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 80) || "layer";
}

const FILE_TYPES: Record<string, { itemType: string; fileType: string; ext: string; mime: string }> = {
	csv: { itemType: "CSV", fileType: "csv", ext: "csv", mime: "text/csv" },
	geojson: { itemType: "GeoJson", fileType: "geojson", ext: "geojson", mime: "application/geo+json" },
};
const ITEM_FILE_TYPES: Record<string, string> = {
	CSV: "csv", GeoJson: "geojson", Shapefile: "shapefile", "File Geodatabase": "fileGeodatabase",
	"Microsoft Excel": "excel", GeoPackage: "geopackage",
};

const TOO_LARGE_HINT = "Upload large files in ArcGIS Online, then publish them with item_id.";

/**
 * A download's text, refused as soon as it passes maxBytes (by its Content-Length, or while it streams in), so a
 * huge file never sits whole in the Worker's memory before the size check.
 */
export async function readCapped(res: Response, host: string, maxBytes = MAX_DOWNLOAD_BYTES): Promise<string> {
	const tooLarge = () => new ArcGISError(`The file at ${host} is larger than ${maxBytes} bytes. ${TOO_LARGE_HINT}`, "too_large");
	if (Number(res.headers.get("Content-Length")) > maxBytes) {
		await res.body?.cancel().catch(() => undefined);
		throw tooLarge();
	}
	if (!res.body) return "";
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > maxBytes) {
			await reader.cancel().catch(() => undefined);
			throw tooLarge();
		}
		text += decoder.decode(value, { stream: true });
	}
	return text + decoder.decode();
}

async function availableName(ctx: Ctx, wanted: string): Promise<string> {
	const orgId = ctx.props.orgId;
	if (!orgId) return `${wanted}_${Date.now()}`;
	for (let i = 1; i <= 5; i++) {
		const name = i === 1 ? wanted : `${wanted}_${i}`;
		try {
			const res = await ctx.request(`${base(ctx)}/portals/${orgId}/isServiceNameAvailable`,
				{ name, type: "Feature Service" });
			if (res.available) return name;
		} catch {
			return `${wanted}_${Date.now()}`;
		}
	}
	return `${wanted}_${Date.now()}`;
}

export async function publish(ctx: Ctx, args: PublishArgs) {
	const title = args.title?.trim();
	if (!title) throw new ArcGISError("title is required.", "bad_argument");
	const sources = ["csv_text", "geojson_text", "url", "item_id"].filter((k) => (args as any)[k]);
	if (sources.length !== 1) {
		throw new ArcGISError("Give exactly one source: csv_text, geojson_text, url (a public CSV/GeoJSON) or item_id "
			+ "(an uploaded CSV / GeoJSON / Shapefile / File Geodatabase item).", "bad_argument");
	}
	let kind: string | null = args.csv_text ? "csv" : args.geojson_text ? "geojson" : null;
	let content = args.csv_text ?? args.geojson_text ?? null;
	if (args.url) {
		const u = new URL(args.url);
		if (u.protocol !== "https:") throw new ArcGISError("url must be https.", "bad_argument");
		ctx.budget?.take();
		content = await withTimeout(u.href, REQUEST_TIMEOUT_MS, async (signal) => {
			const res = await fetch(u.href, { signal }); // public fetch (global_fetch_strictly_public); no token is sent
			if (!res.ok) throw new ArcGISError(`Could not download ${u.hostname}: HTTP ${res.status}`, "download_failed");
			return readCapped(res, u.hostname);
		});
		kind = /\.(geo)?json(\?|$)/i.test(u.pathname) || content.trimStart().startsWith("{") ? "geojson" : "csv";
	}
	if (content !== null && content.length > MAX_UPLOAD_CHARS) {
		throw new ArcGISError(`The data is ${content.length} characters; the limit here is ${MAX_UPLOAD_CHARS}. ${TOO_LARGE_HINT}`,
			"too_large");
	}

	// Geocoding spends credits: ask BEFORE uploading anything, so a refusal leaves no orphan item behind.
	const rows = kind === "csv" && content !== null ? Math.max(0, content.trim().split(/\r?\n/).length - 1) : 0;
	const geocodeNote = "This spends ArcGIS Online credits.";
	const byAddress = Boolean(args.address_fields) && !(args.latitude_field && args.longitude_field);
	if (byAddress && !ctx.props.isPortal) {
		requireConfirm(args.confirm, `Publishing ${rows || "the"} rows by address (geocoding)`,
			{ estimated_credits: rows ? Math.round(rows * GEOCODE_CREDITS_EACH * 100) / 100 : null }, geocodeNote);
	}

	const folderId = await resolveFolder(ctx, args.folder, true);
	const folderPath = `${userPath(ctx)}${folderId ? `/${folderId}` : ""}`;
	let sourceId: string;
	let fileType: string;
	let uploaded = false;
	if (args.item_id) {
		const src = await getItem(ctx, args.item_id);
		fileType = ITEM_FILE_TYPES[src.type];
		if (!fileType) throw new ArcGISError(`${src.type} items cannot be published here.`, "unsupported");
		sourceId = src.id;
	} else {
		const ft = FILE_TYPES[kind!];
		if (!ctx.upload) throw new ArcGISError("Uploads are not available in this context.", "unsupported");
		const added = await ctx.upload(`${folderPath}/addItem`, {
			type: ft.itemType, title, tags: (args.tags ?? ["arcgis-web-mcp"]).join(","),
			snippet: args.snippet ?? "Uploaded by ArcGIS Web MCP",
		}, { name: `${serviceName(title)}.${ft.ext}`, content: content!, type: ft.mime });
		if (!added.id) throw new ArcGISError(`The upload did not create an item: ${JSON.stringify(added).slice(0, 200)}`, "upload_failed");
		sourceId = added.id;
		fileType = ft.fileType;
		uploaded = true;
	}
	const dropUpload = async () => {
		if (uploaded) {
			await cleanup(ctx, () => ctx.request(`${userPath(ctx)}/items/${sourceId}/delete`, { permanentDelete: true }).catch(() => null));
		}
	};

	let pp: Record<string, unknown> = {};
	if (fileType === "csv" || fileType === "excel") {
		const analyzed = await ctx.request(`${base(ctx)}/content/features/analyze`,
			{ itemid: sourceId, filetype: fileType, sourceLocale: "en" });
		pp = { ...(analyzed.publishParameters ?? {}) };
		if (args.latitude_field && args.longitude_field) {
			Object.assign(pp, { locationType: "coordinates", latitudeFieldName: args.latitude_field,
				longitudeFieldName: args.longitude_field });
		} else if (args.address_fields) {
			Object.assign(pp, { locationType: "address", addressFields: args.address_fields });
		}
		if (pp.locationType === "address" && !ctx.props.isPortal && !args.confirm) {
			// analyze detected address columns on its own: remove the upload, then ask
			await dropUpload();
			requireConfirm(false, `Publishing ${rows || "the"} rows by address (geocoding; the file has address columns)`,
				{ estimated_credits: rows ? Math.round(rows * GEOCODE_CREDITS_EACH * 100) / 100 : null,
					avoid_credits: "pass latitude_field + longitude_field if the data has coordinates" }, geocodeNote);
		}
	}
	pp.name = args.overwrite ? (args.service_name ?? serviceName(title)) : await availableName(ctx, serviceName(title));
	const pub = await ctx.request(`${userPath(ctx)}/publish`, { itemid: sourceId, filetype: fileType,
		publishParameters: pp, ...(args.overwrite ? { overwrite: "true" } : {}) }).catch(async (e) => {
		await dropUpload();
		throw e;
	});
	const svc = (pub.services ?? [])[0] ?? {};
	if (!svc.serviceItemId || svc.success === false) {
		await dropUpload();
		throw new ArcGISError(`Publishing failed: ${JSON.stringify(svc.error ?? svc).slice(0, 300)}`, "publish_failed");
	}
	// wait=false returns as soon as the job is started; the job is then checked with portal_item action=job_status
	const status = !svc.jobId ? "completed" : args.wait === false ? "processing" : await pollJob(ctx, {
		what: "Publishing", reserve: 2, failed: "publish_failed",
		check: () => ctx.request(`${userPath(ctx)}/items/${svc.serviceItemId}/status`, { jobId: svc.jobId, jobType: "publish" }),
	});
	const published = await getItem(ctx, svc.serviceItemId);
	let layers: unknown[] = [];
	if (published.url) ctx.trust(published.url); // just published here, so its service is the portal's
	if (status === "completed" && published.url && ctx.hosts.allows(published.url)) {
		const s = await ctx.request(published.url);
		layers = [...(s.layers ?? []), ...(s.tables ?? [])].map((l: any, index: number) => ({ index, id: l.id, name: l.name,
			url: `${published.url}/${l.id}` }));
	}
	audit(ctx.props, { tool: "portal_publish", action: "publish", target: title, ok: true,
		details: { source: sourceId, published: svc.serviceItemId } });
	return { source_item_id: sourceId, published_item: itemCard(published, ctx.props.portal), layers,
		...(status === "completed" ? { status }
			: stillRunning(status, { item_id: svc.serviceItemId, job_id: svc.jobId, job_type: "publish" })) };
}

/**
 * Read/write rights on a published layer: capabilities is a comma list of Query,Create,Update,Delete (and
 * Uploads,Editing). Needs the item owner or an administrator; the per-person answer is sharing (portal_share) plus
 * the role's features:user:edit privilege.
 */
export async function setCapabilities(ctx: Ctx, args: { layer_url: string; capabilities: string; confirm?: boolean }) {
	const url = args.layer_url.replace(/\/+$/, "");
	const sameHost = new URL(url).host === new URL(ctx.props.portal).host;
	if (!/^https:\/\//.test(url) && !sameHost) {
		throw new ArcGISError("layer_url must be an https layer URL.", "bad_argument");
	}
	if (!sameHost) await ctx.ensureAllowed(url);
	const allowed = new Set(["Query", "Create", "Update", "Delete", "Uploads", "Editing"]);
	const wanted = args.capabilities.split(",").map((c) => c.trim()).filter(Boolean);
	const bad = wanted.filter((c) => !allowed.has(c));
	if (bad.length) throw new ArcGISError(`Unknown capability: ${bad.join(", ")}. Use Query,Create,Update,Delete.`, "bad_argument");
	const before = await ctx.request(url);
	requireConfirm(args.confirm, `Change the capabilities of ${url}`,
		{ layer_url: url, before: before?.capabilities ?? null, after: wanted.join(",") },
		"Capabilities decide whether anyone can add, change or delete features in this layer.");
	// capabilities live on the service's admin endpoint as an updateDefinition document; the layer URL answers
	// "Invalid query parameters" to a bare capabilities parameter
	const res = await ctx.request(`${adminUrl(serviceOf(url))}/updateDefinition`,
		{ updateDefinition: { capabilities: wanted.join(",") } });
	const after = await ctx.request(url);
	audit(ctx.props, { tool: "portal_publish", action: "set_capabilities", target: url, ok: Boolean(res?.success ?? true),
		details: { before: before?.capabilities ?? null, after: after?.capabilities ?? null } });
	return { layer_url: url, capabilities_before: before?.capabilities ?? null, capabilities_after: after?.capabilities ?? wanted.join(","),
		success: res?.success ?? true };
}
