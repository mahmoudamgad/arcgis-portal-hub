import { describe, expect, it } from "vitest";
import { app } from "../../src/tools/portal_app/handler";
import { button, cameraInfo, QC_MIN_VERSION, QC_VERSION, userInput } from "../../src/tools/portal_app/quickcapture";
import { fakeCtx, ID, ID2, silence, SVC, USER } from "../helpers";

// The item, the qc.project.json resource and every key in it are those of 60 public QuickCapture projects read from
// ArcGIS Online in 2026-12 (the key set is the one version 1.25.0 projects carry); see quickcapture.ts.
const NEW = "d".repeat(32);
const MAP = "c".repeat(32);
const trees = { name: "Trees", type: "Feature Layer", geometryType: "esriGeometryPoint", capabilities: "Create,Query,Update,Editing", hasAttachments: true,
	fields: [{ name: "OBJECTID", type: "esriFieldTypeOID", editable: false }, { name: "GlobalID", type: "esriFieldTypeGlobalID", editable: false },
		{ name: "SPECIES", type: "esriFieldTypeString", alias: "Species", nullable: true,
			domain: { type: "codedValue", codedValues: [{ code: "OAK", name: "Oak" }, { code: "PINE", name: "Pine" }, { code: "ELM", name: "Elm" }] } },
		{ name: "HEIGHT", type: "esriFieldTypeDouble", alias: "Height (m)", nullable: false }, { name: "NOTES", type: "esriFieldTypeString", alias: "Notes" },
		{ name: "ESRIGNSS_H_RMS", type: "esriFieldTypeDouble" }, { name: "esrignss_fixdatetime", type: "esriFieldTypeDate" },
		{ name: "CreationDate", type: "esriFieldTypeDate" }, { name: "Shape__Length", type: "esriFieldTypeDouble" }] };
const paths = { name: "Paths", type: "Feature Layer", geometryType: "esriGeometryPolyline", capabilities: "Create,Query", hasAttachments: false,
	fields: [{ name: "OBJECTID", type: "esriFieldTypeOID", editable: false }, { name: "KIND", type: "esriFieldTypeString" }] };

function setup(extra: Record<string, (p: Record<string, unknown>) => unknown> = {}) {
	silence();
	return fakeCtx({
		[`/content/items/${ID}`]: () => ({ id: ID, title: "City trees", type: "Feature Service", url: SVC, owner: "jdoe_gis" }),
		[`/content/items/${MAP}`]: () => ({ id: MAP, title: "Parks map", type: "Web Map", owner: "jdoe_gis" }),
		[SVC]: () => ({ layers: [{ id: 0, name: "Trees", geometryType: "esriGeometryPoint" }, { id: 1, name: "Paths", geometryType: "esriGeometryPolyline" }],
			tables: [{ id: 2, name: "Visits" }] }),
		[`${SVC}/0`]: () => trees, [`${SVC}/1`]: () => paths,
		[`${SVC}/2`]: () => ({ name: "Visits", type: "Table", capabilities: "Create,Query", fields: [] }),
		"/community/self": () => ({ username: "jdoe_gis", email: "jane@example.org" }),
		[`${USER}/addItem`]: () => ({ id: NEW, success: true }),
		[`${USER}/items/${NEW}/addResources`]: () => ({ success: true }),
		[`${USER}/items/${NEW}/delete`]: () => ({ success: true }),
		[`/content/items/${NEW}`]: () => ({ id: NEW, title: "Tree capture", type: "QuickCapture Project", owner: "jdoe_gis" }),
		...extra,
	});
}
const projectOf = (calls: any[]) => {
	const res = calls.find((c) => c.url.endsWith("/addResources"));
	return { res, file: JSON.parse(String(res.file.content)) };
};

describe("portal_app: QuickCapture", () => {
	it("creates the item without data and writes the project as its qc.project.json resource", async () => {
		const { ctx, calls } = setup();
		const out: any = await app(ctx, { kind: "quickcapture", target: ID, title: "Tree capture", webmap_id: MAP,
			options: { columns: 3, background: "#00364A", buttons: [
				{ label: "Oak", values: { species: "OAK" }, group: "Planting", color: "#F9E54E", photo: "required", ask: ["HEIGHT"] },
				{ label: "Pine", values: { SPECIES: "PINE" }, group: "Planting", ask: ["height", "NOTES"], map_after: true, shape: "rectangle", size: "large" },
				{ label: "Path", layer: "paths", group: "Lines" }] } } as any);
		const add = calls.find((c) => c.url.endsWith("/addItem"))!.params;
		expect(add).toEqual({ type: "QuickCapture Project", title: "Tree capture", typeKeywords: "QuickCapture,QuickCapture Project",
			tags: "QuickCapture,arcgis-web-mcp", snippet: "QuickCapture project for City trees" });
		const { res, file } = projectOf(calls);
		expect(res.params).toMatchObject({ fileName: "qc.project.json" });
		expect(res.params.resourcesPrefix).toBeUndefined();
		expect(Object.keys(file).sort()).toEqual(["arcadeExpressions", "basemap", "dataSources", "itemId", "minVersion", "notificationsInfo", "preferences",
			"templateGroups", "tracking", "userInputs", "version"]);
		expect(file).toMatchObject({ itemId: NEW, version: QC_VERSION, minVersion: QC_MIN_VERSION, notificationsInfo: { webhooks: [] }, arcadeExpressions: [],
			basemap: { type: "WebMap", itemId: MAP, mapAreas: [], required: true, useDefaultBasemap: false, zoomLevel: null },
			tracking: { enabled: false, required: false, lastKnownLocationsUpdateInterval: 60, tracksUploadInterval: -1, tracksCategory: "${projectName}",
				lastKnownLocationsCategory: "${projectName}" } });
		expect(file.preferences).toEqual({ allowEditLocation: true, splitScreen: false, mapLayout: "right", backgroundColor: "#00364a", distanceThreshold: 10,
			excludeNetworkLocations: false, horizontalAccuracyError: null, horizontalAccuracyWarning: 30, undoThreshold: 6, adminEmail: "jane@example.org",
			coordinateNotationFormat: "DD", allowExpiredLocations: false,
			excludeLocationsWhenStationary: { enabled: false, timeThreshold: null, accelerometerThreshold: null } });

		// one data source per layer used, pointing at the layer
		expect(file.dataSources).toEqual([
			{ featureServiceItemId: ID, dataSourceId: expect.any(String), url: `${SVC}/0`, oicItemId: null, oiflItemId: null, usage: "capture" },
			{ featureServiceItemId: ID, dataSourceId: expect.any(String), url: `${SVC}/1`, oicItemId: null, oiflItemId: null, usage: "capture" }]);
		const [treeSource, pathSource] = file.dataSources.map((d: any) => d.dataSourceId);

		// groups in the order they first appear, on a dark background
		expect(file.templateGroups.map((g: any) => [g.label, g.name, g.columns, g.templates.length])).toEqual([["Planting", "Planting", 3, 2], ["Lines", "Lines", 3, 1]]);
		expect(file.templateGroups[0]).toMatchObject({ backgroundColor: null, columnSpacing: 12, expanded: true, labelColor: "#ffffff", labelFontSize: 16,
			locked: false, rowSpacing: 12, outlineColor: "#E0E0E0" });

		const [oak, pine] = file.templateGroups[0].templates;
		expect(Object.keys(oak).sort()).toEqual(["cameraInfo", "captureInfo", "displayInfo", "fieldInfos", "id", "type", "urlInfo"]);
		expect(oak).toMatchObject({ type: "button", urlInfo: { url: null },
			cameraInfo: { mode: "manual", imageSize: "large", required: true, captureVideo: false, capturePhoto: true, maxMedia: 1, minMedia: 1 },
			captureInfo: { continuous: false, exclusivityGroup: null, dataSourceId: treeSource, inputMode: "locationSensor", type: "esriGeometryPoint",
				usePhotoXY: false, editMap: { showAfterCapture: false, title: null, hint: null } },
			displayInfo: { label: "Oak", shape: "rounded", size: "medium", color: "#f9e54e", labelColor: "#333333", labelFontSize: 14, labelFontWeight: "Bold",
				outlineColor: "#333333", outlineWidth: 0, shadowColor: null, image: null, mapSymbol: "default" } });
		// every editable field once: the value set, the question asked, the device's own reading, or nothing
		expect(oak.fieldInfos).toEqual([{ fieldName: "SPECIES", value: "OAK" }, { fieldName: "HEIGHT", value: "${userInput:001}" },
			{ fieldName: "NOTES", value: null }, { fieldName: "ESRIGNSS_H_RMS", value: "${horizontalAccuracy}" },
			{ fieldName: "esrignss_fixdatetime", value: "${captureTime}" }]);
		expect(pine.fieldInfos.slice(0, 3)).toEqual([{ fieldName: "SPECIES", value: "PINE" }, { fieldName: "HEIGHT", value: "${userInput:001}" },
			{ fieldName: "NOTES", value: "${userInput:002}" }]);
		expect(pine).toMatchObject({ cameraInfo: { mode: "none", maxMedia: 0 }, captureInfo: { editMap: { showAfterCapture: true } },
			displayInfo: { shape: "rectangle", size: "large", color: "#007ac2", labelColor: "#ffffff" } });

		// a line is recorded while its button is on
		expect(file.templateGroups[1].templates[0].captureInfo).toMatchObject({ continuous: true, type: "esriGeometryPolyline", dataSourceId: pathSource });

		// a question per field, shared by the buttons that ask it
		expect(file.userInputs.map((u: any) => [u.id, u.label, u.fieldType, u.required, u.mode])).toEqual([
			["001", "Height (m)", "esriFieldTypeDouble", true, "button"], ["002", "Notes", "esriFieldTypeString", false, "button"]]);
		expect(out).toMatchObject({ kind: "quickcapture", app: { id: NEW }, open_in_app: `https://quickcapture.arcgis.app/?itemID=${NEW}`,
			basemap: "Parks map", asks: ["Height (m)", "Notes"],
			groups: [{ label: "Planting", columns: 3, buttons: ["Oak", "Pine"] }, { label: "Lines", columns: 3, buttons: ["Path"] }] });
	});

	it("without buttons: one per value of a field, or one per layer that can take features", async () => {
		const byField = setup();
		await app(byField.ctx, { kind: "quickcapture", target: ID, options: { button_field: "species" } } as any);
		const coded = projectOf(byField.calls).file;
		expect(coded.templateGroups).toHaveLength(1);
		expect(coded.templateGroups[0].label).toBe("City trees capture");
		expect(coded.templateGroups[0].templates.map((t: any) => [t.displayInfo.label, t.fieldInfos[0].value])).toEqual([["Oak", "OAK"], ["Pine", "PINE"], ["Elm", "ELM"]]);
		expect(coded.basemap).toEqual({ type: null, itemId: null, mapAreas: [], required: true, useDefaultBasemap: true, zoomLevel: null });
		expect(byField.calls.some((c) => c.url.endsWith("/query"))).toBe(false); // coded values need no query

		const distinct = setup({ [`${SVC}/1/query`]: () => ({ features: [{ attributes: { KIND: "Trail" } }, { attributes: { KIND: "Road" } }] }) });
		await app(distinct.ctx, { kind: "quickcapture", target: ID, layer: "Paths", options: { button_field: "KIND" } } as any);
		expect(distinct.calls.find((c) => c.url.endsWith("/query"))!.params).toMatchObject({ returnDistinctValues: true, outFields: "KIND" });
		expect(projectOf(distinct.calls).file.templateGroups[0].templates.map((t: any) => t.displayInfo.label)).toEqual(["Trail", "Road"]);

		const perLayer = setup();
		const out: any = await app(perLayer.ctx, { kind: "quickcapture", target: ID } as any);
		expect(out.groups[0].buttons).toEqual(["Trees", "Paths"]); // the table takes no button
		expect(out.layers).toEqual([{ layer: "Trees", geometry: "point", buttons: 1 }, { layer: "Paths", geometry: "polyline", buttons: 1 }]);
	});

	it("the pieces: camera cases, a coded question, a button's checks", () => {
		expect(cameraInfo("optional")).toEqual({ mode: "manual", imageSize: "large", captureVideo: false, capturePhoto: true, required: false, maxMedia: 1, minMedia: 0 });
		expect(cameraInfo(undefined)).toMatchObject({ mode: "none", required: false });
		const ask = userInput("003", trees.fields[2]);
		expect(ask).toMatchObject({ id: "003", label: "Species", required: false, showEvent: "onEnd", autoCompleteMaxEntries: 5, mode: "button",
			domain: { type: "codedValue", allowOther: false, codedValues: [{ name: "Oak", code: "OAK" }, { name: "Pine", code: "PINE" }, { name: "Elm", code: "ELM" }],
				range: [], multiline: false, showScanner: false } });
		expect(Object.keys(ask.domain).sort()).toEqual(["allowOther", "codedValues", "dateTime", "dynamicList", "hint", "inputMask", "multiline", "name",
			"range", "showScanner", "type"]);
		const layer = { url: `${SVC}/0`, info: trees, dataSourceId: "ds" };
		expect(() => button({ label: "X", values: { SPECIES: "BIRCH" } }, layer, 0, new Map())).toThrow(/SPECIES takes "OAK", "PINE", "ELM"; got "BIRCH"/);
		expect(() => button({ label: "X", values: { AGE: 3 } }, layer, 2, new Map())).toThrow(/buttons\[2\] \("X"\): 'Trees' has no field 'AGE'/);
		expect(() => button({ label: " " }, layer, 0, new Map())).toThrow(/label is required/);
		expect(() => button({ label: "X", values: { NOTES: "a" }, ask: ["notes"] }, layer, 0, new Map([["ds|NOTES", "001"]]))).toThrow(/both set by values and asked for/);
		expect(() => button({ label: "X", shape: "circle" as any }, layer, 0, new Map())).toThrow(/shape must be rounded \| rectangle/);
		expect(() => button({ label: "X", photo: "required" }, { ...layer, info: paths }, 0, new Map())).toThrow(/has no attachments/);
	});

	it("refuses what cannot work before creating anything, and removes the item if the project file cannot be saved", async () => {
		const noEdit = setup({ [`${SVC}/0`]: () => ({ ...trees, capabilities: "Query" }) });
		await expect(app(noEdit.ctx, { kind: "quickcapture", target: ID, options: { buttons: [{ label: "Oak" }] } } as any)).rejects.toThrow(/does not allow adding features/);
		const table = setup();
		await expect(app(table.ctx, { kind: "quickcapture", target: ID, options: { buttons: [{ label: "Visit", layer: 2 }] } } as any))
			.rejects.toThrow(/without point, line or polygon geometry/);
		const many = setup();
		await expect(app(many.ctx, { kind: "quickcapture", target: ID, options: { buttons: Array.from({ length: 49 }, (_, i) => ({ label: `B${i}` })) } } as any))
			.rejects.toMatchObject({ code: "too_many" });
		const noMail = setup({ "/community/self": () => ({ username: "jdoe_gis" }) });
		await expect(app(noMail.ctx, { kind: "quickcapture", target: ID } as any)).rejects.toThrow(/options\.admin_email is required/);
		const notLayer = setup({ [`/content/items/${ID2}`]: () => ({ id: ID2, title: "M", type: "Web Map" }) });
		await expect(app(notLayer.ctx, { kind: "quickcapture", target: ID2 } as any)).rejects.toThrow(/must be a Feature Service/);
		for (const c of [noEdit, table, many, noMail, notLayer]) expect(c.calls.some((x) => x.url.endsWith("/addItem"))).toBe(false);

		const broken = setup({ [`${USER}/items/${NEW}/addResources`]: () => { throw new Error("upload failed"); } });
		await expect(app(broken.ctx, { kind: "quickcapture", target: ID } as any)).rejects.toThrow(/upload failed/);
		expect(broken.urls().at(-1)).toMatch(new RegExp(`/items/${NEW}/delete$`));

		const guide: any = await app(setup().ctx, { kind: "quickcapture", action: "templates" } as any);
		expect(guide.guide.create).toContain("QuickCapture project");
		expect(guide.options.buttons).toContain("ask [FIELD, ...]");
	});
});
