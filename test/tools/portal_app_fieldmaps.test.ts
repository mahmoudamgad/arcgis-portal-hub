import { describe, expect, it } from "vitest";
import { areaOf, geofence, geofenceExpression, MAX_TILES, offlineSettings, searchSettings, tileLevels } from "../../src/tools/portal_app/fieldmaps-offline";
import { app } from "../../src/tools/portal_app/handler";
import { fakeCtx, ID, silence, SVC, USER } from "../helpers";

// The web map shapes (applicationProperties.offline and .viewing.search, geotriggersInfo, the item keywords) are those of
// 566 public field web maps read from ArcGIS Online in 2026-12 and of the web map specification; the map-area requests
// are those of the ArcGIS API for Python (arcgis-mapping 5.1.0) and the packaging REST reference. See fieldmaps-offline.ts.
const MAP = "c".repeat(32);
const AREA = "e".repeat(32);
const PKG = "https://packaging.arcgis.com/arcgis/rest/services/OfflinePackaging/GPServer";
const sites = { name: "Sites", geometryType: "esriGeometryPolygon", capabilities: "Create,Delete,Query,Update,Editing,Sync", hasAttachments: true,
	fields: [{ name: "OBJECTID", type: "esriFieldTypeOID", editable: false }, { name: "NAME", type: "esriFieldTypeString", length: 80 },
		{ name: "CODE", type: "esriFieldTypeInteger" }, { name: "STATUS", type: "esriFieldTypeString", domain: { codedValues: [{ code: "A", name: "Active" }] } },
		{ name: "AREA_HA", type: "esriFieldTypeDouble" }] };
const poles = { name: "Poles", geometryType: "esriGeometryPoint", capabilities: "Create,Query,Update,Editing,Sync", fields: [
	{ name: "OBJECTID", type: "esriFieldTypeOID", editable: false }, { name: "TAG", type: "esriFieldTypeString", length: 20 }] };
const LAYERS = [{ op: { id: "op-sites", title: "Sites", url: `${SVC}/0` }, info: sites }, { op: { id: "op-poles", title: "Poles", url: `${SVC}/1` }, info: poles }];

function setup(opts: { mapData?: Record<string, unknown>; keywords?: string[]; routes?: Record<string, (p: Record<string, unknown>) => unknown>; poles?: unknown; enterprise?: boolean } = {}) {
	silence();
	let saved: any = null;
	let keywords = opts.keywords ?? ["ArcGIS Online", "Explorer Web Map", "Map", "Online Map", "Web Map"];
	const out = fakeCtx({
		"/portals/self": () => ({ urlKey: "acme", customBaseUrl: "maps.arcgis.com", isPortal: false, helperServices: { packaging: { url: PKG } } }),
		[`/content/items/${MAP}`]: () => ({ id: MAP, title: "Field work", type: "Web Map", owner: "jdoe_gis", typeKeywords: keywords }),
		[`/content/items/${MAP}/data`]: () => ({ operationalLayers: [{ id: "op-sites", title: "Sites", url: `${SVC}/0`, layerType: "ArcGISFeatureLayer" },
			{ id: "op-poles", title: "Poles", url: `${SVC}/1`, layerType: "ArcGISFeatureLayer" }, { id: "tiles", title: "Imagery", layerType: "ArcGISTiledMapServiceLayer" }],
		spatialReference: { wkid: 102100, latestWkid: 3857 }, bookmarks: [{ name: "Depot", extent: { xmin: 1, ymin: 2, xmax: 3, ymax: 4, spatialReference: { wkid: 102100 } } }],
		...(opts.mapData ?? {}) }),
		[`${SVC}/0`]: () => sites, [`${SVC}/1`]: () => opts.poles ?? poles,
		[`${USER}/items/${MAP}/update`]: (p) => { saved = JSON.parse(String(p.text)); keywords = String(p.typeKeywords).split(","); return { success: true }; },
		...(opts.routes ?? {}),
	}, opts.enterprise ? { username: "jdoe_gis", fullName: null, role: null, orgId: null, orgName: null, isPortal: true, portal: "https://www.arcgis.com",
		accessToken: "T".repeat(20), refreshToken: null, expiresAt: Date.now() + 1e6 } : undefined);
	return { ...out, saved: () => saved, keywords: () => keywords };
}

describe("portal_app: Field Maps offline, search and geofences", () => {
	it("offline settings take the specification's values; what the map already had is kept", () => {
		expect(offlineSettings({})).toEqual({ editableLayers: { download: "featuresAndAttachments", sync: "syncFeaturesAndAttachments" },
			readonlyLayers: { downloadAttachments: true } });
		expect(offlineSettings({ download: "features", sync: "features_upload_attachments", readonly_attachments: false, device_basemap: "City.tpkx" },
			{ syncDataOptions: 49164, connectedOnlineLayers: [{ id: "x" }] })).toEqual({ syncDataOptions: 49164, connectedOnlineLayers: [{ id: "x" }],
			editableLayers: { download: "features", sync: "syncFeaturesUploadAttachments" }, readonlyLayers: { downloadAttachments: false },
			offlinebasemap: { referenceBasemapName: "City.tpkx" } });
		expect(offlineSettings({ download: "none", sync: "upload_only" }).editableLayers).toEqual({ download: "none", sync: "uploadFeaturesAndAttachments" });
		expect(() => offlineSettings({ download: "everything" })).toThrow(/options\.offline\.download must be features_and_attachments \| features \| none/);
		expect(() => offlineSettings({ device_basemap: "C:\\maps\\City.tpk" })).toThrow(/file name on the device/);
	});

	it("search: the layers entry real maps carry; coded and decimal fields are refused", () => {
		expect(searchSettings({ hint: "Site or pole", places: false, layers: [{ layer: "sites", field: "name" }, { layer: 1, field: "TAG", exact: true },
			{ layer: "op-sites", field: "CODE" }] }, LAYERS)).toEqual({ enabled: true, disablePlaceFinder: true, hintText: "Site or pole", layers: [
			{ field: { exactMatch: false, name: "NAME", type: "esriFieldTypeString" }, id: "op-sites" },
			{ field: { exactMatch: true, name: "TAG", type: "esriFieldTypeString" }, id: "op-poles" },
			{ field: { exactMatch: true, name: "CODE", type: "esriFieldTypeInteger" }, id: "op-sites" }] });
		expect(searchSettings({}, LAYERS)).toEqual({ enabled: true, disablePlaceFinder: false, hintText: "Place or Address", layers: [] });
		expect(() => searchSettings({ layers: [{ layer: "Sites", field: "STATUS" }] }, LAYERS)).toThrow(/STATUS cannot be searched/);
		expect(() => searchSettings({ layers: [{ layer: "Sites", field: "AREA_HA" }] }, LAYERS)).toThrow(/text and whole-number fields/);
		expect(() => searchSettings({ layers: [{ layer: "Roads", field: "NAME" }] }, LAYERS)).toThrow(/no feature layer 'Roads' \(it has Sites, Poles\)/);
	});

	it("a geofence is the fence geotrigger Field Maps Designer saves, its Arcade included", () => {
		expect(geofence({ name: "Camp", layer: "Sites", message: "Entering camp {name}" }, LAYERS, 0)).toEqual({ type: "fence",
			enterExitRule: "enterContainsAndExitDoesNotIntersect", feed: { type: "deviceLocation" }, feedAccuracyMode: "useGeometry",
			fenceNotificationRule: "enterOrExit",
			fenceParameters: { fenceSource: { layerId: "op-sites", type: "featureLayer" }, filter: {}, bufferDistance: 0, type: "features" }, name: "Camp",
			notificationOptions: { expressionInfo: { returnType: "string",
				// exactly a Designer-made one read from a public map
				expression: "{\n  'message': `Entering camp ${$fencefeature['NAME']}`,\n  'actions': IIF($fencenotificationtype == 'entered', [ 'showMessage' ], [])\n}" },
			requestedActions: ["showMessage"] } });
		expect(geofenceExpression("Exiting Track - turn around", sites, "exit", "x"))
			.toBe("{\n  'message': `Exiting Track - turn around`,\n  'actions': IIF($fencenotificationtype == 'exited', [ 'showMessage' ], [])\n}");
		expect(geofenceExpression("At ${NAME} `now`", sites, "both", "x")).toBe("{\n  'message': `At ${$fencefeature['NAME']} now`,\n  'actions': [ 'showMessage' ]\n}");
		expect(geofence({ name: "Pole", layer: "Poles", message: "Near a pole", buffer: 20 }, LAYERS, 1).fenceParameters.bufferDistance).toBe(20);
		expect(() => geofence({ name: "Pole", layer: "Poles", message: "Near a pole" }, LAYERS, 1)).toThrow(/point or line layer, so the geofence needs a buffer/);
		expect(() => geofence({ name: "X", layer: "Sites", message: "In {OWNER}" }, LAYERS, 0)).toThrow(/\{OWNER\}, which is not a field of 'Sites'/);
		expect(() => geofence({ name: "X", layer: "Sites", message: " " }, LAYERS, 0)).toThrow(/message is required/);
		expect(() => geofence({ name: "X", layer: "Sites", message: "m", on: "leave" as any }, LAYERS, 0)).toThrow(/on must be enter \| exit \| both/);
	});

	it("saves them in the web map and sets the item keywords the apps read", async () => {
		const s = setup({ mapData: { applicationProperties: { viewing: { basemapGallery: { enabled: true } }, offline: { syncDataOptions: 8460 } },
			geotriggersInfo: { geotriggers: [{ type: "fence", name: "Camp", old: true }, { type: "fence", name: "Depot" }] } } });
		const out: any = await app(s.ctx, { kind: "fieldmaps", webmap_id: MAP, options: {
			offline: { download: "features", sync: "features_upload_attachments", readonly_attachments: false }, use_in_field_maps: false,
			search: { layers: [{ layer: "Sites", field: "NAME" }] }, geofences: [{ name: "camp", layer: "Sites", message: "Entering {NAME}" }] } } as any);
		const data = s.saved();
		expect(data.applicationProperties).toEqual({
			viewing: { basemapGallery: { enabled: true }, search: { enabled: true, disablePlaceFinder: false, hintText: "Place or Address",
				layers: [{ field: { exactMatch: false, name: "NAME", type: "esriFieldTypeString" }, id: "op-sites" }] } },
			offline: { syncDataOptions: 8460, editableLayers: { download: "features", sync: "syncFeaturesUploadAttachments" }, readonlyLayers: { downloadAttachments: false } } });
		// the geofence of the same name is replaced, the other one kept
		expect(data.geotriggersInfo.geotriggers.map((g: any) => [g.name, Boolean(g.old)])).toEqual([["Depot", false], ["camp", false]]);
		expect(data.operationalLayers[0].formInfo.title).toBe("Sites"); // the forms are still made
		expect(s.keywords()).toEqual(expect.arrayContaining(["Offline", "FieldMapsDisabled", "Web Map"]));
		expect(out).toMatchObject({ offline: true, shown_in_field_maps: false, search: ["Sites: NAME"], geofences: ["camp"],
			offline_settings: { editableLayers: { download: "features" } } });
		expect(out.areas).toBeUndefined();
	});

	it("offline false turns it off; offline true without Sync on every layer is not turned on; a bad option saves nothing", async () => {
		const off = setup({ keywords: ["Web Map", "Offline", "FieldMapsDisabled"] });
		const out: any = await app(off.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { offline: false, use_in_field_maps: true } } as any);
		expect(off.keywords().sort()).toEqual(["OfflineDisabled", "Web Map"]);
		expect(out).toMatchObject({ offline: false, shown_in_field_maps: true });

		const noSync = setup({ poles: { ...poles, capabilities: "Create,Query,Editing" } });
		const res: any = await app(noSync.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { offline: true } } as any);
		expect(res.offline).toBe(false);
		expect(res.notes[0]).toMatch(/every layer must have Sync enabled/);
		await expect(app(noSync.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "North", bookmark: "Depot" }] } } as any))
			.rejects.toThrow(/Offline areas need every feature layer of the map to have Sync enabled/);

		const bad = setup();
		await expect(app(bad.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { geofences: [{ name: "P", layer: "Poles", message: "m" }] } } as any))
			.rejects.toThrow(/needs a buffer/);
		await expect(app(bad.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "A", extent: [31, 30, 32] }] } } as any))
			.rejects.toThrow(/extent is \[xmin, ymin, xmax, ymax\]/);
		expect(bad.saved()).toBeNull();
	});
});

describe("portal_app: Field Maps offline map areas", () => {
	it("an area is a bookmark, a box or a polygon, in the map's own coordinate system", () => {
		const data = { spatialReference: { wkid: 102100, latestWkid: 3857 }, bookmarks: [{ name: "Depot", extent: { xmin: 1, ymin: 2, xmax: 3, ymax: 4 } }] };
		expect(areaOf({ name: "a", bookmark: "depot" }, data, 0)).toEqual({ areaType: "BOOKMARK", area: { name: "Depot" }, extent: { xmin: 1, ymin: 2, xmax: 3, ymax: 4 } });
		const box = areaOf({ name: "a", extent: [31.3, 30.1, 31.2, 30.0] }, data, 0); // corners in any order
		expect(box.areaType).toBe("ENVELOPE");
		expect(box.area.spatialReference).toEqual({ latestWkid: 3857, wkid: 102100 });
		expect(box.area.xmin as number).toBeCloseTo(3473168.1, 0);
		expect(box.area.xmax as number).toBeGreaterThan(box.area.xmin as number);
		expect(box.area.ymin as number).toBeCloseTo(3503549.8, 0);
		const poly = areaOf({ name: "a", polygon: [[31, 30], [31, 31], [32, 31]] }, data, 0);
		expect(poly.areaType).toBe("POLYGON");
		expect((poly.area.rings as number[][][])[0]).toHaveLength(4); // closed
		expect((poly.area.rings as number[][][])[0][0]).toEqual((poly.area.rings as number[][][])[0][3]);
		expect(areaOf({ name: "a", extent: [31, 30, 32, 31] }, { spatialReference: { wkid: 4326 } }, 0).area)
			.toEqual({ spatialReference: { wkid: 4326 }, xmin: 31, ymin: 30, xmax: 32, ymax: 31 });
		expect(() => areaOf({ name: "a", bookmark: "Yard" }, data, 2)).toThrow(/options\.areas\[2\]: the map has no bookmark 'Yard' \(it has Depot\)/);
		expect(() => areaOf({ name: "a" }, data, 0)).toThrow(/exactly one of bookmark/);
		expect(() => areaOf({ name: "a", extent: [3473168, 3503549, 3484300, 3516000] }, data, 0)).toThrow(/coordinates are longitude, latitude/);
		expect(() => areaOf({ name: "a", extent: [31, 30, 32, 31] }, { spatialReference: { wkid: 32636 } }, 0)).toThrow(/Use a bookmark of the map/);
	});

	const jobs = (setupStates: string[]) => ({
		[`/content/items/${MAP}/relatedItems`]: () => ({ relatedItems: [{ id: "f".repeat(32), title: "South", properties: { status: "complete" } }] }),
		[`${PKG}/CreateMapArea/submitJob`]: () => ({ jobId: "j-create", jobStatus: "esriJobSubmitted" }),
		[`${PKG}/CreateMapArea/jobs/j-create`]: () => ({ jobStatus: "esriJobSucceeded", results: { mapAreaItemId: { paramUrl: "results/mapAreaItemId" } } }),
		[`${PKG}/CreateMapArea/jobs/j-create/results/mapAreaItemId`]: () => ({ paramName: "mapAreaItemId", dataType: "GPString", value: AREA }),
		[`/content/items/${AREA}`]: () => ({ id: AREA, title: "North", type: "Map Area", owner: "jdoe_gis", properties: null }),
		[`${USER}/items/${AREA}/update`]: () => ({ success: true }),
		[`${PKG}/SetupMapArea/submitJob`]: () => ({ jobId: "j-setup", jobStatus: "esriJobSubmitted" }),
		[`${PKG}/SetupMapArea/jobs/j-setup`]: () => ({ jobStatus: setupStates.shift() ?? "esriJobExecuting", results: { packages: { paramUrl: "results/packages" } } }),
		[`${PKG}/SetupMapArea/jobs/j-setup/results/packages`]: () => ({ value: [{ source: `${SVC}`, itemId: "1".repeat(32), state: "new" },
			{ source: "https://tiles.example/MapServer", error: "Export tiles is not enabled" }] }),
	});

	it("follows the Python API: CreateMapArea, the area item's text and properties, then SetupMapArea", async () => {
		const s = setup({ routes: jobs(["esriJobExecuting", "esriJobSucceeded"]) });
		const out: any = await app(s.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "North", extent: [31.2, 30.0, 31.3, 30.1] }] } } as any);
		const sent = (suffix: string) => s.calls.filter((c) => c.url.endsWith(suffix));
		const order = s.calls.map((c) => c.url.replace(/^.*(sharing\/rest|GPServer)\//, "")).filter((u) => /CreateMapArea|SetupMapArea|update$|relatedItems$/.test(u));
		expect(order).toEqual([`content/items/${MAP}/relatedItems`, `content/users/jdoe_gis/items/${MAP}/update`, "CreateMapArea/submitJob", "CreateMapArea/jobs/j-create",
			"CreateMapArea/jobs/j-create/results/mapAreaItemId", `content/users/jdoe_gis/items/${AREA}/update`, "SetupMapArea/submitJob",
			"SetupMapArea/jobs/j-setup", "SetupMapArea/jobs/j-setup", "SetupMapArea/jobs/j-setup/results/packages"]);
		expect(sent("/relatedItems")[0].params).toEqual({ relationshipType: "Map2Area", direction: "forward", num: 100 });
		const create = sent("CreateMapArea/submitJob")[0].params as any;
		expect(create).toMatchObject({ mapItemId: MAP, areaType: "ENVELOPE", outputName: { title: "North" } });
		expect(create.area.spatialReference).toEqual({ latestWkid: 3857, wkid: 102100 });
		const update = sent(`/items/${AREA}/update`)[0].params as any;
		expect(update).toMatchObject({ title: "North", typeKeywords: "Map, Map Area", clearEmptyFields: true });
		expect(JSON.parse(update.text)).toEqual({ mapAreas: { mapAreaTileScale: { minScale: null, maxScale: null }, mapAreaRefreshParams: { type: "never" },
			mapAreasScheduledUpdatesEnabled: false } });
		expect(update.properties).toMatchObject({ status: "processing", extent: create.area, area: create.area });
		expect(sent("SetupMapArea/submitJob")[0].params).toEqual({ mapAreaItemId: AREA, mapLayersToIgnore: [], tileServices: [] });
		expect(s.keywords()).toContain("Offline"); // the service requires the keyword on the map
		// a layer that could not be packaged is reported even though the job succeeded
		expect(out.areas).toEqual([{ name: "North", area_item_id: AREA, from: "envelope", status: "packaged with errors", packages: 1,
			failed: [{ layer: "https://tiles.example/MapServer", error: "Export tiles is not enabled" }] }]);
		expect(out.areas_before).toBe(1);
	});

	it("packaging that is not done in time comes back as a job to check; Enterprise takes extent / bookmark", async () => {
		const slow = setup({ routes: jobs([]) });
		const out: any = await app(slow.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "North", bookmark: "Depot" }] } } as any);
		expect(out.areas[0]).toMatchObject({ name: "North", area_item_id: AREA, from: "bookmark", status: "packaging (it can take minutes)",
			job: `${PKG}/SetupMapArea/jobs/j-setup` });
		expect(slow.calls.find((c) => c.url.endsWith("CreateMapArea/submitJob"))!.params).toMatchObject({ areaType: "BOOKMARK", area: { name: "Depot" } });
		expect(slow.calls.find((c) => c.url.endsWith(`/items/${AREA}/update`))!.params.properties).toEqual({ status: "processing", extent: expect.any(Object) });

		const portal = setup({ routes: jobs(["esriJobSucceeded"]), enterprise: true });
		await app(portal.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "North", bookmark: "Depot" }] } } as any);
		const p = portal.calls.find((c) => c.url.endsWith("CreateMapArea/submitJob"))!.params as any;
		expect(p.bookmark).toBe("Depot");
		expect(p.areaType).toBeUndefined();
		await expect(app(portal.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "West", polygon: [[31, 30], [31, 31], [32, 31]] }] } } as any))
			.rejects.toThrow(/on ArcGIS Enterprise an area is an extent or a bookmark/);
	});

	// The ArcGIS Online tiling scheme, as the World_Topo_Map basemap of a real web map carries it.
	const LODS = Array.from({ length: 24 }, (_, level) => ({ level, resolution: 156543.03392800014 / 2 ** level, scale: 591657527.591555 / 2 ** level }));
	const TOPO = "https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer";

	it("tile levels: as deep as the area allows, or down to the scale asked for", () => {
		const block = { xmin: 3476919.58, ymin: 3509129.73, xmax: 3477364.86, ymax: 3509386.93 }; // 445 m x 257 m
		const small = tileLevels(LODS, block);
		expect(small.levels).toEqual(Array.from({ length: 20 }, (_, i) => i)); // down to buildings, no further by default
		expect(small.tiles).toBeLessThan(200);
		expect(small.minScale).toBeCloseTo(591657527.59, 1);
		expect(small.maxScale).toBeCloseTo(1128.497, 2);
		const city = tileLevels(LODS, { xmin: 3440000, ymin: 3480000, xmax: 3500000, ymax: 3540000 }); // 60 km across
		expect(city.levels.at(-1)).toBe(16); // stops before the package passes the tile budget
		expect(city.tiles).toBeLessThanOrEqual(MAX_TILES);
		expect(tileLevels(LODS, block, 4514).levels.at(-1)).toBe(17); // an explicit scale wins, whatever the size
		expect(tileLevels(LODS, { xmin: 3440000, ymin: 3480000, xmax: 3500000, ymax: 3540000 }, 2257).levels.at(-1)).toBe(18);
		expect(tileLevels(LODS, null).levels).toHaveLength(20);
		expect(tileLevels([], block)).toEqual({ levels: [], tiles: 0, minScale: 0, maxScale: 0 });
	});

	// Run against ArcGIS Online on 2026-12-10: with tileServices empty the basemap failed ("EstimateExportTileLevels failed"),
	// with each tiled layer and its levels named the tile package was made and the service set the area to "complete".
	it("names every tiled layer of the map with its levels, or the basemap is not packaged", async () => {
		const withBasemap = { baseMap: { title: "Topographic", baseMapLayers: [{ url: `${TOPO}/`, layerType: "ArcGISTiledMapServiceLayer", resourceInfo: { tileInfo: { lods: LODS } } },
			{ id: "vt", layerType: "VectorTileLayer", styleUrl: `https://www.arcgis.com/sharing/rest/content/items/${"7".repeat(32)}/resources/styles/root.json` }] } };
		const VT = "https://basemaps.arcgis.com/arcgis/rest/services/World_Basemap_v2/VectorTileServer";
		const s = setup({ mapData: withBasemap, routes: { ...jobs(["esriJobSucceeded"]),
			[`/content/items/${"7".repeat(32)}`]: () => ({ id: "7".repeat(32), type: "Vector Tile Service", url: VT }), [VT]: () => ({ tileInfo: { lods: LODS.slice(0, 17) } }),
			[`/content/items/${AREA}`]: () => ({ id: AREA, title: "North", type: "Map Area", owner: "jdoe_gis",
				properties: { status: "processing", extent: { spatialReference: { latestWkid: 3857, wkid: 102100 }, xmin: 3476919.58, ymin: 3509129.73, xmax: 3477364.86, ymax: 3509386.93 } } }) } });
		const out: any = await app(s.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "North", extent: [31.2337, 30.0434, 31.2377, 30.0454], max_scale: 4514 }] } } as any);
		const sent = s.calls.find((c) => c.url.endsWith("SetupMapArea/submitJob"))!.params as any;
		expect(sent.tileServices).toEqual([{ url: TOPO, levels: "0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17" },
			{ url: VT, levels: "0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16" }]); // the vector layer has no level 17: it goes as deep as it has
		const update = s.calls.find((c) => c.url.endsWith(`/items/${AREA}/update`))!.params as any;
		expect(JSON.parse(update.text).mapAreas.mapAreaTileScale.maxScale).toBeCloseTo(4513.99, 1); // the deepest level any of its layers is packaged to
		expect(JSON.parse(update.text).mapAreas.mapAreaTileScale.minScale).toBeCloseTo(591657527.59, 1);
		expect(update.properties.status).toBe("processing"); // what the service wrote is kept; it sets complete / failed itself
		expect(out.areas[0].basemap_detail).toMatchObject({ down_to_scale: 4514 });
		await expect(app(s.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "X", bookmark: "Depot", max_scale: 3 }] } } as any))
			.rejects.toThrow(/max_scale is a map scale/);
	});

	it("limits: three areas a call, sixteen a map, no name twice; a failed job is an error", async () => {
		const s = setup({ routes: jobs([]) });
		const four = Array.from({ length: 4 }, (_, i) => ({ name: `A${i}`, bookmark: "Depot" }));
		await expect(app(s.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: four } } as any)).rejects.toMatchObject({ code: "too_many" });
		await expect(app(s.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "south", bookmark: "Depot" }] } } as any))
			.rejects.toThrow(/already has an area named 'south'/);
		const full = setup({ routes: { ...jobs([]), [`/content/items/${MAP}/relatedItems`]: () => ({ relatedItems: Array.from({ length: 15 }, (_, i) => ({ id: ID, title: `Z${i}` })) }) } });
		await expect(app(full.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "A", bookmark: "Depot" }, { name: "B", bookmark: "Depot" }] } } as any))
			.rejects.toThrow(/A map can have 16 offline areas; this one has 15/);
		expect(s.calls.some((c) => c.url.endsWith("CreateMapArea/submitJob"))).toBe(false);

		const failing = setup({ routes: { ...jobs([]), [`${PKG}/CreateMapArea/jobs/j-create`]: () => ({ jobStatus: "esriJobFailed",
			messages: [{ type: "esriJobMessageTypeError", description: "A map area already exists for this extent." }] }) } });
		await expect(app(failing.ctx, { kind: "fieldmaps", webmap_id: MAP, options: { areas: [{ name: "North", bookmark: "Depot" }] } } as any))
			.rejects.toMatchObject({ code: "area_failed", message: "Creating the map area 'North' failed: A map area already exists for this extent." });
	});
});
