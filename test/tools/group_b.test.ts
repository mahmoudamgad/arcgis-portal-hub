/** B4: a chart schema only for a build that is known. B6: the guide names logo_size. B7: unknown keys are reported. */
import { describe, expect, it } from "vitest";
import { CHART_SCHEMA_BY_BUILD, chartConfigVersion, serialWidget, unknownKeys, unknownLayoutKeys } from "../../src/tools/portal_app/dashboard";
import { KIND_GUIDE } from "../../src/tools/portal_app/guide";

describe("B4: the chart schema by build", () => {
	it("answers the known 4.x builds from the table, and refuses an unknown one instead of 25.0.0", () => {
		expect(chartConfigVersion("4.32")).toBe("18.1.0");
		expect(chartConfigVersion("4.31")).toBe("18.0.0");
		expect(chartConfigVersion("4.30")).toBe("17.2.1");
		expect(chartConfigVersion("5.1")).toBe("25.1.0");
		// a 4.x build nobody has filled in: no schema, never the 5.x one
		expect(chartConfigVersion("4.99")).toBeNull();
		expect(Object.values(CHART_SCHEMA_BY_BUILD)).not.toContain("25.0.0");
	});

	it("refuses to build a chart when the schema is unknown, and says which builds are known", () => {
		const layer: any = { url: "https://services1.arcgis.com/ORG/arcgis/rest/services/pts/FeatureServer/0",
			info: { name: "pts", fields: [{ name: "CAT", type: "esriFieldTypeString" }, { name: "N", type: "esriFieldTypeInteger" }] },
			geometryType: "esriGeometryPoint" };
		const spec: any = { type: "bar", name: "By category", category: "CAT", statistic: "count" };
		const refused: any = (() => {
			try {
				return serialWidget(layer, spec, false, undefined, [], "", "4.99");
			} catch (e) {
				return e;
			}
		})();
		expect(String(refused.message)).not.toBe("");
		expect(refused.code).toBe("unknown_chart_schema");
		expect(String(refused.message)).toContain("4.99");
		expect(String(refused.message)).toContain("4.32 -> 18.1.0");
	});
});

describe("B6: the dashboard guide", () => {
	it("names logo_size, with the two values Dashboards accepts", () => {
		const guide = JSON.stringify(KIND_GUIDE.dashboard);
		expect(guide).toContain("logo_size");
		expect(guide).toContain("large");
	});
});

describe("B7: unknown keys", () => {
	it("lists the keys an options bag does not accept, and keeps the ones it does", () => {
		expect(unknownKeys({ header: false, legend: true, gridlines: 1 }, ["header", "subtitle"])).toEqual(["legend", "gridlines"]);
		expect(unknownKeys({ header: false }, ["header"])).toEqual([]);
		expect(unknownKeys(undefined, ["header"])).toEqual([]);
		expect(unknownKeys([1, 2], ["header"])).toEqual([]);
	});

	it("walks a layout tree and reports the keys the grammar does not know, with their path", () => {
		const layout = { rows: [{ size: 40, columns: [{ widget: 0, weight: 2 }, { widget: 1, span: 3 }] }, { widget: 2 }] };
		expect(unknownLayoutKeys(layout)).toEqual(["layout.rows[0].columns[0].weight", "layout.rows[0].columns[1].span"]);
		expect(unknownLayoutKeys({ widget: 0 })).toEqual([]);
	});
});
