/**
 * The sample portal the demo answers with. It is not a portal: no ArcGIS account, no portal URL, no credentials. Every
 * name, id and coordinate here is invented for the demo, and the domain is `.invalid` (a TLD that never resolves), so a
 * demo request cannot accidentally reach anything real even if the fixture router is bypassed.
 *
 * The dataset is deliberately small and shaped like a real Enterprise portal: a hosted feature service with two layers,
 * a public view of one of them, a web map and a dashboard that use them, three groups, and one public layer that is
 * editable by anyone - which is what portal_audit action=public is for.
 */

export const DEMO_PORTAL = "https://demo.arcgis-sample.invalid/portal";
export const DEMO_SERVER = "https://demo.arcgis-sample.invalid/server/rest/services";
export const DEMO_ORG_ID = "0123456789abcdef0123456789abcdef";
export const DEMO_USER = "demo.gis";
export const DEMO_VERSION = "11.5";

export type DemoField = {
	name: string;
	type: "esriFieldTypeOID" | "esriFieldTypeString" | "esriFieldTypeDouble" | "esriFieldTypeInteger" | "esriFieldTypeDate";
	alias: string;
	length?: number;
	editable: boolean;
	nullable: boolean;
};

export type DemoFeature = { attributes: Record<string, unknown>; geometry?: Record<string, unknown> };

export type DemoLayer = {
	id: number;
	name: string;
	geometryType: "esriGeometryPoint" | "esriGeometryPolygon" | "esriGeometryPolyline";
	fields: DemoField[];
	features: DemoFeature[];
	capabilities: string;
	description: string;
	/** The layer the service's "everyone can edit this" example uses. */
	editableByAnyone?: boolean;
};

export type DemoService = { name: string; description: string; layers: DemoLayer[]; capabilities: string };

const oid: DemoField = { name: "OBJECTID", type: "esriFieldTypeOID", alias: "OBJECTID", editable: false, nullable: false };
const str = (name: string, alias: string, length = 80): DemoField =>
	({ name, type: "esriFieldTypeString", alias, length, editable: true, nullable: true });
const dbl = (name: string, alias: string): DemoField =>
	({ name, type: "esriFieldTypeDouble", alias, editable: true, nullable: true });
const int = (name: string, alias: string): DemoField =>
	({ name, type: "esriFieldTypeInteger", alias, editable: true, nullable: true });
const date = (name: string, alias: string): DemoField =>
	({ name, type: "esriFieldTypeDate", alias, editable: true, nullable: true });

/** A square around a point, which is all a demo parcel needs to be: the geometry is read, never drawn here. */
function square(lon: number, lat: number, size = 0.004): Record<string, unknown> {
	return { rings: [[[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]]],
		spatialReference: { wkid: 4326 } };
}

function point(lon: number, lat: number): Record<string, unknown> {
	return { x: lon, y: lat, spatialReference: { wkid: 4326 } };
}

const PARCELS: DemoLayer = {
	id: 0,
	name: "Parcels",
	geometryType: "esriGeometryPolygon",
	capabilities: "Query,Create,Update,Delete,Uploads,Editing",
	description: "County parcels: who owns them, how they are zoned and what they are worth.",
	fields: [oid, str("PARCEL_ID", "Parcel ID", 20), str("OWNER", "Owner", 120), str("ZONING", "Zoning", 10),
		dbl("ACRES", "Acres"), int("LAND_VALUE", "Land value (USD)"), date("LAST_SALE", "Last sale")],
	features: [
		{ attributes: { OBJECTID: 1, PARCEL_ID: "RIV-0001", OWNER: "Cedar Ridge Holdings", ZONING: "R1", ACRES: 0.31, LAND_VALUE: 184000, LAST_SALE: 1590000000000 }, geometry: square(-117.52, 33.91) },
		{ attributes: { OBJECTID: 2, PARCEL_ID: "RIV-0002", OWNER: "M. Alvarez", ZONING: "R1", ACRES: 0.28, LAND_VALUE: 166000, LAST_SALE: 1550000000000 }, geometry: square(-117.515, 33.91) },
		{ attributes: { OBJECTID: 3, PARCEL_ID: "RIV-0003", OWNER: "M. Alvarez", ZONING: "R1", ACRES: 0.26, LAND_VALUE: 158000, LAST_SALE: 1500000000000 }, geometry: square(-117.51, 33.91) },
		{ attributes: { OBJECTID: 4, PARCEL_ID: "RIV-0004", OWNER: "Riverbend Grocers", ZONING: "C1", ACRES: 1.12, LAND_VALUE: 940000, LAST_SALE: 1670000000000 }, geometry: square(-117.52, 33.905, 0.008) },
		{ attributes: { OBJECTID: 5, PARCEL_ID: "RIV-0005", OWNER: "Riverbend Grocers", ZONING: "C1", ACRES: 0.74, LAND_VALUE: 610000, LAST_SALE: 1660000000000 }, geometry: square(-117.51, 33.905, 0.006) },
		{ attributes: { OBJECTID: 6, PARCEL_ID: "RIV-0006", OWNER: "Sunfield Farms LLC", ZONING: "AG", ACRES: 42.5, LAND_VALUE: 1275000, LAST_SALE: 1400000000000 }, geometry: square(-117.55, 33.93, 0.03) },
		{ attributes: { OBJECTID: 7, PARCEL_ID: "RIV-0007", OWNER: "Sunfield Farms LLC", ZONING: "AG", ACRES: 38.2, LAND_VALUE: 1146000, LAST_SALE: 1400000000000 }, geometry: square(-117.51, 33.93, 0.028) },
		{ attributes: { OBJECTID: 8, PARCEL_ID: "RIV-0008", OWNER: "County Transit Authority", ZONING: "I1", ACRES: 6.8, LAND_VALUE: 2040000, LAST_SALE: 1430000000000 }, geometry: square(-117.53, 33.895, 0.012) },
		{ attributes: { OBJECTID: 9, PARCEL_ID: "RIV-0009", OWNER: "H. Nakamura", ZONING: "R2", ACRES: 0.44, LAND_VALUE: 271000, LAST_SALE: 1600000000000 }, geometry: square(-117.505, 33.9) },
		{ attributes: { OBJECTID: 10, PARCEL_ID: "RIV-0010", OWNER: "H. Nakamura", ZONING: "R2", ACRES: 0.41, LAND_VALUE: 258000, LAST_SALE: 1600000000000 }, geometry: square(-117.5, 33.9) },
		{ attributes: { OBJECTID: 11, PARCEL_ID: "RIV-0011", OWNER: "Cedar Ridge Holdings", ZONING: "C1", ACRES: 2.05, LAND_VALUE: 1620000, LAST_SALE: 1680000000000 }, geometry: square(-117.5, 33.915, 0.01) },
		{ attributes: { OBJECTID: 12, PARCEL_ID: "RIV-0012", OWNER: "Vacant", ZONING: "AG", ACRES: 15.3, LAND_VALUE: 402000, LAST_SALE: null }, geometry: square(-117.56, 33.9, 0.02) },
	],
};

const STREET_LIGHTS: DemoLayer = {
	id: 0,
	name: "Street Lights",
	geometryType: "esriGeometryPoint",
	capabilities: "Query,Create,Update,Editing",
	description: "Street light inventory and status, from the public works inspections.",
	fields: [oid, str("LIGHT_ID", "Light ID", 20), str("STATUS", "Status", 12), int("WATTAGE", "Wattage"),
		str("ROAD", "Road", 60), date("INSPECTED", "Last inspected")],
	features: [
		{ attributes: { OBJECTID: 1, LIGHT_ID: "SL-1001", STATUS: "OK", WATTAGE: 90, ROAD: "Cedar Ave", INSPECTED: 1760000000000 }, geometry: point(-117.52, 33.912) },
		{ attributes: { OBJECTID: 2, LIGHT_ID: "SL-1002", STATUS: "OK", WATTAGE: 90, ROAD: "Cedar Ave", INSPECTED: 1760000000000 }, geometry: point(-117.514, 33.912) },
		{ attributes: { OBJECTID: 3, LIGHT_ID: "SL-1003", STATUS: "OUT", WATTAGE: 90, ROAD: "Cedar Ave", INSPECTED: 1759000000000 }, geometry: point(-117.508, 33.912) },
		{ attributes: { OBJECTID: 4, LIGHT_ID: "SL-1004", STATUS: "FAULT", WATTAGE: 150, ROAD: "Riverbend Pkwy", INSPECTED: 1758000000000 }, geometry: point(-117.522, 33.903) },
		{ attributes: { OBJECTID: 5, LIGHT_ID: "SL-1005", STATUS: "OK", WATTAGE: 150, ROAD: "Riverbend Pkwy", INSPECTED: 1761000000000 }, geometry: point(-117.512, 33.903) },
		{ attributes: { OBJECTID: 6, LIGHT_ID: "SL-1006", STATUS: "OUT", WATTAGE: 60, ROAD: "Market St", INSPECTED: 1757000000000 }, geometry: point(-117.5, 33.917) },
		{ attributes: { OBJECTID: 7, LIGHT_ID: "SL-1007", STATUS: "OK", WATTAGE: 60, ROAD: "Market St", INSPECTED: 1761500000000 }, geometry: point(-117.494, 33.917) },
		{ attributes: { OBJECTID: 8, LIGHT_ID: "SL-1008", STATUS: "OK", WATTAGE: 90, ROAD: "Sunfield Rd", INSPECTED: 1761200000000 }, geometry: point(-117.545, 33.928) },
	],
};

const ROAD_CLOSURES: DemoLayer = {
	id: 0,
	name: "Road Closures",
	geometryType: "esriGeometryPoint",
	capabilities: "Query,Create,Update,Delete,Editing",
	description: "Closures reported by public works; the public layer the audit flags as editable by anyone.",
	editableByAnyone: true,
	fields: [oid, str("CLOSURE_ID", "Closure ID", 20), str("ROAD", "Road", 60), str("REASON", "Reason", 120),
		str("STATUS", "Status", 12), date("START_DATE", "Start date")],
	features: [
		{ attributes: { OBJECTID: 1, CLOSURE_ID: "RC-2026-011", ROAD: "Cedar Ave", REASON: "Water main repair", STATUS: "Closed", START_DATE: 1761600000000 }, geometry: point(-117.517, 33.909) },
		{ attributes: { OBJECTID: 2, CLOSURE_ID: "RC-2026-012", ROAD: "Market St", REASON: "Resurfacing", STATUS: "Closed", START_DATE: 1761700000000 }, geometry: point(-117.497, 33.915) },
		{ attributes: { OBJECTID: 3, CLOSURE_ID: "RC-2026-009", ROAD: "Sunfield Rd", REASON: "Tree clearing", STATUS: "Open", START_DATE: 1761200000000 }, geometry: point(-117.548, 33.927) },
		{ attributes: { OBJECTID: 4, CLOSURE_ID: "RC-2026-013", ROAD: "Riverbend Pkwy", REASON: "Signal fault", STATUS: "Closed", START_DATE: 1761750000000 }, geometry: point(-117.516, 33.901) },
		{ attributes: { OBJECTID: 5, CLOSURE_ID: "RC-2026-014", ROAD: "Riverbend Pkwy", REASON: "Signal fault", STATUS: "Closed", START_DATE: 1761750000000 }, geometry: point(-117.506, 33.901) },
		{ attributes: { OBJECTID: 6, CLOSURE_ID: "RC-2026-008", ROAD: "Cedar Ave", REASON: "Sidewalk works", STATUS: "Open", START_DATE: 1761000000000 }, geometry: point(-117.511, 33.909) },
	],
};

export const DEMO_SERVICES: Record<string, DemoService> = {
	Parcels: { name: "Parcels", description: "County parcel fabric (sample data)", capabilities: "Query,Extract", layers: [PARCELS] },
	StreetLights: { name: "StreetLights", description: "Street light inventory (sample data)", capabilities: "Query,Extract", layers: [STREET_LIGHTS] },
	RoadClosures: { name: "RoadClosures", description: "Road closures reported by public works (sample data)", capabilities: "Query,Create,Update,Delete,Uploads,Editing", layers: [ROAD_CLOSURES] },
};

export type DemoItem = {
	id: string;
	title: string;
	type: string;
	owner: string;
	access: "private" | "shared" | "org" | "public";
	url?: string;
	created: number;
	modified: number;
	tags: string[];
	typeKeywords: string[];
	snippet: string;
	description: string;
	size: number;
	numViews: number;
	protected?: boolean;
	groupIds?: string[];
	data?: unknown;
};

const T = (iso: string) => Date.parse(iso);

export const DEMO_ITEMS: DemoItem[] = [
	{
		id: "a1b2c3d4e5f60718293a4b5c6d7e8f01", title: "Parcels", type: "Feature Service", owner: DEMO_USER, access: "org",
		url: `${DEMO_SERVER}/Parcels/FeatureServer`, created: T("2025-03-04T09:12:00Z"), modified: T("2026-11-28T16:40:00Z"),
		tags: ["parcels", "land", "sample"], typeKeywords: ["Hosted Service", "ArcGIS Server"],
		snippet: "County parcels with owner, zoning, acreage and land value.",
		description: "The parcel fabric published from the assessor extract. Owner, zoning, acreage and land value per parcel.",
		size: 2_411_234, numViews: 842, groupIds: ["1a2b3c4d5e6f708192a3b4c5d6e7f801"],
	},
	{
		id: "a1b2c3d4e5f60718293a4b5c6d7e8f02", title: "Parcels (public view)", type: "Feature Service", owner: DEMO_USER,
		access: "public", url: `${DEMO_SERVER}/Parcels/FeatureServer`, created: T("2025-06-19T13:05:00Z"),
		modified: T("2026-09-02T11:20:00Z"), tags: ["parcels", "open data", "sample"],
		typeKeywords: ["Hosted Service", "View Service"], snippet: "Public view of the parcels layer: owner names removed.",
		description: "A view of the Parcels layer published for open data. It shows zoning and acreage, not owner names.",
		size: 1_002_110, numViews: 4_120, groupIds: ["2b3c4d5e6f708192a3b4c5d6e7f80112"],
	},
	{
		id: "b2c3d4e5f60718293a4b5c6d7e8f0112", title: "Street Lights", type: "Feature Service", owner: DEMO_USER,
		access: "org", url: `${DEMO_SERVER}/StreetLights/FeatureServer`, created: T("2025-04-11T08:00:00Z"),
		modified: T("2026-11-30T07:45:00Z"), tags: ["street lights", "public works", "sample"],
		typeKeywords: ["Hosted Service"], snippet: "Street light inventory with status and last inspection.",
		description: "Every street light the county maintains, with its status from the latest inspection.",
		size: 640_512, numViews: 356, groupIds: ["1a2b3c4d5e6f708192a3b4c5d6e7f801"],
	},
	{
		id: "c3d4e5f60718293a4b5c6d7e8f011223", title: "Road Closures", type: "Feature Service", owner: DEMO_USER,
		access: "public", url: `${DEMO_SERVER}/RoadClosures/FeatureServer`, created: T("2025-05-02T10:30:00Z"),
		modified: T("2026-12-01T18:02:00Z"), tags: ["closures", "roads", "sample"],
		typeKeywords: ["Hosted Service"], snippet: "Road closures reported by public works.",
		description: "Closures reported by public works crews, with the reason and the start date.",
		size: 320_118, numViews: 2_905, groupIds: ["2b3c4d5e6f708192a3b4c5d6e7f80112"],
	},
	{
		id: "d4e5f60718293a4b5c6d7e8f01122334", title: "Riverside County Overview", type: "Web Map", owner: DEMO_USER,
		access: "org", created: T("2025-07-08T15:22:00Z"), modified: T("2026-11-29T09:15:00Z"),
		tags: ["web map", "overview", "sample"], typeKeywords: ["ArcGIS Online", "Map"],
		snippet: "Parcels, street lights and closures on one map.",
		description: "The map the public counter uses: parcels, street lights and current closures.",
		size: 48_210, numViews: 1_508, groupIds: ["1a2b3c4d5e6f708192a3b4c5d6e7f801"],
		data: {
			operationalLayers: [
				{ id: "parcels", title: "Parcels", url: `${DEMO_SERVER}/Parcels/FeatureServer/0`, itemId: "a1b2c3d4e5f60718293a4b5c6d7e8f01", opacity: 0.8 },
				{ id: "lights", title: "Street Lights", url: `${DEMO_SERVER}/StreetLights/FeatureServer/0`, itemId: "b2c3d4e5f60718293a4b5c6d7e8f0112", opacity: 1 },
				{ id: "closures", title: "Road Closures", url: `${DEMO_SERVER}/RoadClosures/FeatureServer/0`, itemId: "c3d4e5f60718293a4b5c6d7e8f011223", opacity: 1 },
			],
			baseMap: { baseMapLayers: [{ id: "topo", title: "World Topographic Map", layerType: "ArcGISTiledMapServiceLayer",
				url: "https://demo.arcgis-sample.invalid/server/rest/services/World_Topo_Map/MapServer" }] },
			spatialReference: { wkid: 102100 },
		},
	},
	{
		id: "e5f60718293a4b5c6d7e8f0112233445", title: "Road Closures Dashboard", type: "Dashboard", owner: DEMO_USER,
		access: "org", created: T("2025-09-14T12:00:00Z"), modified: T("2026-12-01T19:30:00Z"),
		tags: ["dashboard", "closures", "sample"], typeKeywords: ["Dashboard"],
		snippet: "Open and closed closures by road, refreshed by the crews.",
		description: "A dashboard over the Road Closures layer: open vs closed, and where they are.",
		size: 61_004, numViews: 733, groupIds: ["1a2b3c4d5e6f708192a3b4c5d6e7f801"],
		data: { widgets: [{ id: "w1", type: "indicator", title: "Open closures" }, { id: "w2", type: "map", title: "Where" }] },
	},
	{
		id: "f60718293a4b5c6d7e8f011223344556", title: "Street light inventory 2026", type: "CSV", owner: DEMO_USER,
		access: "private", created: T("2026-01-15T09:00:00Z"), modified: T("2026-01-15T09:00:00Z"),
		tags: ["inventory", "spreadsheet"], typeKeywords: ["CSV"], snippet: "The spreadsheet the Street Lights layer came from.",
		description: "Exported from the maintenance system; published as the Street Lights layer.", size: 18_442, numViews: 12,
	},
	{
		id: "0718293a4b5c6d7e8f01122334455667", title: "Zoning Lookup", type: "Experience Builder", owner: DEMO_USER,
		access: "public", created: T("2026-02-20T14:10:00Z"), modified: T("2026-10-05T10:00:00Z"),
		tags: ["zoning", "public", "sample"], typeKeywords: ["Experience Builder"],
		snippet: "Public zoning lookup built on the parcels view.",
		description: "An Experience Builder app where residents look up the zoning of an address.",
		size: 92_330, numViews: 5_602, groupIds: ["2b3c4d5e6f708192a3b4c5d6e7f80112"],
	},
];

export type DemoGroup = { id: string; title: string; owner: string; access: "private" | "org" | "public";
	description: string; tags: string[]; created: number; members: string[]; isInvitationOnly: boolean };

export const DEMO_GROUPS: DemoGroup[] = [
	{ id: "1a2b3c4d5e6f708192a3b4c5d6e7f801", title: "GIS Editors", owner: DEMO_USER, access: "org",
		description: "Staff who maintain the county layers.", tags: ["editors", "internal"], created: T("2025-02-01T08:00:00Z"),
		members: [DEMO_USER, "s.okafor", "l.moreau"], isInvitationOnly: true },
	{ id: "2b3c4d5e6f708192a3b4c5d6e7f80112", title: "Open Data", owner: DEMO_USER, access: "public",
		description: "What the county publishes for everyone.", tags: ["open data"], created: T("2025-05-20T08:00:00Z"),
		members: [DEMO_USER], isInvitationOnly: false },
	{ id: "3c4d5e6f708192a3b4c5d6e7f8011223", title: "Public Safety", owner: "s.okafor", access: "private",
		description: "Closure and incident coordination.", tags: ["closures", "private"], created: T("2025-08-09T08:00:00Z"),
		members: ["s.okafor", "l.moreau"], isInvitationOnly: true },
];

export const DEMO_USERS: Record<string, { username: string; fullName: string; role: string; groups: string[] }> = {
	[DEMO_USER]: { username: DEMO_USER, fullName: "Dana Whitfield", role: "org_publisher", groups: DEMO_GROUPS.map((g) => g.id) },
	"s.okafor": { username: "s.okafor", fullName: "Samuel Okafor", role: "org_user", groups: ["1a2b3c4d5e6f708192a3b4c5d6e7f801", "3c4d5e6f708192a3b4c5d6e7f8011223"] },
	"l.moreau": { username: "l.moreau", fullName: "Léa Moreau", role: "org_user", groups: ["1a2b3c4d5e6f708192a3b4c5d6e7f801", "3c4d5e6f708192a3b4c5d6e7f8011223"] },
};
