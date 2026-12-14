/** The portal profile: which versions a build writes, read from the portal or derived from the compatibility table. */
import { describe, expect, it } from "vitest";
import { nearestRow, portalProfile, portalProfileBlock } from "../../src/tools/portal_app/profile";
import { profileOf } from "../../src/tools/portal_profile/handler";
import { fakeCtx, props } from "../helpers";

const PORTAL = "https://gis.example.com/portal";

/** A portal that reports `version` (or nothing) and, optionally, its Dashboards build and Experience Builder manifest. */
function profileFor(opts: { version?: string; dashboards?: string; exb?: string; isPortal?: boolean; chartVersions?: string[] } = {}) {
	const routes: Record<string, () => unknown> = {
		"/portals/self": () => ({ currentVersion: opts.version, urlKey: "gis_staging", owningSystemUrl: `${PORTAL}/arcgis`,
			isPortal: opts.isPortal ?? true }),
	};
	if (opts.dashboards) {
		routes["apps/dashboards/"] = () => `<html><script src="assets/nickel-${opts.dashboards}.js"></script>`
			+ (opts.chartVersions ? `<script src="assets/chunk.32858.abc.js"></script>` : "") + `</html>`;
		routes[`assets/nickel-${opts.dashboards}.js`] = () => `window.a={"buildVersion":"${opts.dashboards}"}`;
	}
	// the Dashboards bundle's own list of chart schemas: the newest is the one to write
	if (opts.chartVersions) routes["assets/chunk.32858.abc.js"] = () => `window.b={"chartConfigVersions":${JSON.stringify(opts.chartVersions)}}`;
	if (opts.exb) routes["apps/experiencebuilder/manifest.json"] = () => ({ exbVersion: opts.exb });
	const { ctx } = fakeCtx(routes, { ...props, portal: PORTAL, isPortal: opts.isPortal ?? true });
	return { ctx, run: () => portalProfile(ctx) };
}

describe("portal profile", () => {
	it("11.5: reads the Dashboards build and pairs the rest from the table", async () => {
		const { run } = profileFor({ version: "11.5", dashboards: "4.32.0" });
		const p = await run();
		expect(p).toMatchObject({ version: "11.5", urlKey: "gis_staging", host: "gis.example.com", isPortal: true });
		expect(p.dashboards).toMatchObject({ version: "4.32.0", estimated: false });
		expect(p.chart).toMatchObject({ version: "18.1.0" }); // no chartConfigVersions read: the 4.32 row of the known-builds table
		expect(p.exb).toMatchObject({ version: "1.17.0", estimated: false }); // 11.5 -> 1.17 is an exact pairing
		expect(p.exb.source).toContain("compatibility table for 11.5");
	});

	it("11.5 reads the portal's own chartConfigVersions and writes the last one, not a schema it does not know", async () => {
		const { run } = profileFor({ version: "11.5", dashboards: "4.32.0", chartVersions: ["17.2.1", "18.0.0", "18.1.0"] });
		const p = await run();
		// 18.1.0 is what the table derives for 4.32; a build the table does not know would leave it empty
		// the version written is read from the list; the derived one is only noted as substituted
		expect(p.chart).toEqual({ version: "18.1.0", estimated: false, versions: ["17.2.1", "18.0.0", "18.1.0"] });
		expect(portalProfileBlock(p).chart).toEqual({ version: "18.1.0", estimated: false, known: ["17.2.1", "18.0.0", "18.1.0"] });
	});

	it("a chart schema the portal does list is written as it is, not marked as an estimate", async () => {
		const { run } = profileFor({ version: "11.5", dashboards: "4.32.0", chartVersions: ["25.0.0", "25.1.0"] });
		// 4.32 derives 18.1.0; the portal's list carries 25.x only, so the newest it lists is written instead
		expect((await run()).chart).toMatchObject({ version: "25.1.0", estimated: false });
	});

	it("a 2025.1 currentVersion is not an Enterprise release: the Dashboards build names the release", async () => {
		// the real portal reports currentVersion "2025.1" and a Dashboards build of 4.32.0, and is Enterprise 11.5
		const p = await profileFor({ version: "2025.1", dashboards: "4.32.0" }).run();
		// the marketing version is kept as reported, but it is not the Enterprise release and is not used for pairing
		expect(p).toMatchObject({ version: null, self_version: "2025.1", enterprise: "11.5", dashboards: { version: "4.32.0", estimated: false } });
		expect(p.fields.version).toMatchObject({ estimated: true, value: null });
		expect(p.fields.version.reason).toMatch(/not an Enterprise release/);
		expect(p.exb).toMatchObject({ version: "1.17.0", estimated: false });
		expect(p.version_note).toMatch(/not an Enterprise release.*4\.32\.0 pairs with 11\.5/);
		expect(portalProfileBlock(p)).toMatchObject({ enterprise: "11.5" });
	});

	it("reads the chart schemas a minified bundle exports under the name, and through the chunk it names", async () => {
		// export{Na as chartConfigVersions} - the array itself is written as Na=[...]
		const direct = profileFor({ version: "11.5", dashboards: "4.32.0" });
		const p = await direct.run();
		expect(p.chart.version).toBe("18.1.0"); // no bundle route in this fixture: the 4.32 row, never read
		const minified = fakeCtx({
			"/portals/self": () => ({ currentVersion: "11.5", urlKey: "gis_staging", isPortal: true }),
			"apps/dashboards/": () => `<html><script src="assets/nickel-4.32.0.js"></script></html>`,
			"assets/nickel-4.32.0.js": () => `window.a={"buildVersion":"4.32.0"};import("chunk.32858.abc.js")`,
			"assets/chunk.32858.abc.js": () => `var Na=["1.0.0","17.2.1","18.0.0","18.1.0"];export{Na as chartConfigVersions};`,
		}, { ...props, portal: PORTAL, isPortal: true });
		const read = await portalProfile(minified.ctx);
		expect(read.chart).toEqual({ version: "18.1.0", estimated: false, versions: ["1.0.0", "17.2.1", "18.0.0", "18.1.0"] });
		expect(read.source.join(" ")).toContain("chunk.32858.abc.js");
	});

	it("reads the Enterprise release from the documented rest/info, not from currentVersion", async () => {
		const { ctx } = fakeCtx({
			"/portals/self": () => ({ currentVersion: "2025.1", urlKey: "gis_staging", owningSystemUrl: `${PORTAL}/arcgis`, isPortal: true }),
			"arcgis/rest/info": () => ({ currentVersion: "11.5", fullVersion: "11.5.0" }),
		}, { ...props, portal: PORTAL, isPortal: true });
		const p = await portalProfile(ctx);
		expect(p.version).toBe("11.5"); // the release, read from the portal's own services root
		expect(p.self_version).toBe("2025.1"); // kept exactly as reported
		expect(p.fields.version).toMatchObject({ value: "11.5", estimated: false });
		expect(p.fields.version.source).toMatch(/\/rest\/info$/);
		expect(p.fields.self_version).toEqual({ value: "2025.1", source: "portals/self currentVersion", estimated: false });
		expect(p.estimated.map((e) => e.field)).not.toContain("version");
	});

	it("reads owningSystemUrl from sharing/rest/info when portals/self leaves it out", async () => {
		const { ctx } = fakeCtx({
			"/portals/self": () => ({ currentVersion: "11.5", isPortal: true }),
			"sharing/rest/info": () => ({ currentVersion: "11.5", owningSystemUrl: `${PORTAL}/arcgis` }),
			"arcgis/rest/info": () => ({ currentVersion: "11.5" }),
		}, { ...props, portal: PORTAL, isPortal: true });
		const p = await portalProfile(ctx);
		expect(p.owningSystemUrl).toBe(`${PORTAL}/arcgis`);
		expect(p.fields.owningSystemUrl).toMatchObject({ value: `${PORTAL}/arcgis`, estimated: false });
	});

	it("a portal that answers everything leaves nothing estimated", async () => {
		const { ctx } = fakeCtx({
			"/portals/self": () => ({ currentVersion: "11.5", urlKey: "gis_staging", owningSystemUrl: `${PORTAL}/arcgis`, isPortal: true }),
			"arcgis/rest/info": () => ({ currentVersion: "11.5" }),
			"apps/dashboards/": () => `<html><script src="assets/nickel-4.32.0.js"></script>`
				+ `<script src="assets/chunk.32858.abc.js"></script></html>`,
			"assets/nickel-4.32.0.js": () => `window.a={"buildVersion":"4.32.0"}`,
			"assets/chunk.32858.abc.js": () => `var Na=["17.2.1","18.0.0","18.1.0"];export{Na as chartConfigVersions};`,
			"apps/experiencebuilder/manifest.json": () => ({ exbVersion: "1.17.0" }),
		}, { ...props, portal: PORTAL, isPortal: true });
		const p = await portalProfile(ctx);
		expect(p.estimated).toEqual([]);
		expect(Object.entries(p.fields).filter(([, f]) => !f.estimated).map(([k]) => k).sort())
			.toEqual(["chart.version", "dashboards.version", "enterprise", "exb.version", "host", "isPortal", "owningSystemUrl",
				"self_version", "urlKey", "version"]);
	});

	it("every field names its source, and each estimated one carries a reason in the response", async () => {
		// a portal that answers only a marketing version: what cannot be read is listed, not silently guessed
		const { ctx } = fakeCtx({ "/portals/self": () => ({ currentVersion: "2025.1" }) }, { ...props, portal: PORTAL });
		const p = await portalProfile(ctx);
		const block = portalProfileBlock(p);
		expect(Object.keys(p.fields).sort()).toEqual(["chart.version", "dashboards.version", "enterprise", "exb.version", "host",
			"isPortal", "owningSystemUrl", "self_version", "urlKey", "version"]);
		expect(block.estimated.map((e) => e.field).sort())
			.toEqual(Object.entries(p.fields).filter(([, f]) => f.estimated).map(([k]) => k).sort());
		for (const e of p.estimated) {
			expect(typeof e.reason).toBe("string");
			expect(e.reason.length).toBeGreaterThan(10);
		}
		expect(p.fields.host).toMatchObject({ estimated: false });
		expect(p.estimated.map((e) => e.field)).toContain("version");
	});

	it("reads the release from the hosting server's rest/info, which the helper services name", async () => {
		// the portal's own /rest/info is the Web Adaptor's HTML page; the federated server's is JSON
		const { ctx } = fakeCtx({
			"/portals/self": () => ({ currentVersion: "2025.1", urlKey: "gis_staging", owningSystemUrl: `${PORTAL}/arcgis`,
				isPortal: true, helperServices: { geometry: { url: "https://gis.example.com/server/rest/services/Utilities/Geometry/GeometryServer" } } }),
			"/server/rest/info": () => ({ currentVersion: "11.5", fullVersion: "11.5.0" }),
		}, { ...props, portal: PORTAL, isPortal: true });
		const p = await portalProfile(ctx);
		expect(p.version).toBe("11.5");
		expect(p.fields.version.source).toBe("https://gis.example.com/server/rest/info");
	});

	it("says which field portals/self left out, instead of claiming it did not answer", async () => {
		// this portal answers, and simply carries no urlKey: the reason has to say that
		const { ctx } = fakeCtx({ "/portals/self": () => ({ currentVersion: "11.5", isPortal: true }) }, { ...props, portal: PORTAL });
		const p = await portalProfile(ctx);
		expect(p.fields.isPortal).toMatchObject({ value: true, estimated: false });
		expect(p.fields.urlKey).toMatchObject({ value: null, estimated: true });
		expect(p.fields.urlKey.reason).toBe("portals/self answered but carries no urlKey");
		expect(p.fields.owningSystemUrl.reason).toBe("portals/self answered but carries no owningSystemUrl");
	});

	it("finds the chart schemas in a chunk the page never names, exported as a getter", async () => {
		const { ctx } = fakeCtx({
			"/portals/self": () => ({ currentVersion: "11.5", urlKey: "gis_staging", owningSystemUrl: `${PORTAL}/arcgis`, isPortal: true }),
			"arcgis/rest/info": () => ({ currentVersion: "11.5" }),
			// the page names nickel only; nickel names the chunk; the chunk exports the list through a getter
			"apps/dashboards/": () => `<html><script src="assets/nickel-4.32.0.js"></script></html>`,
			"assets/nickel-4.32.0.js": () => `window.a={"buildVersion":"4.32.0"};e=>"assets/"+("chunk.32858.7f3a.js")`,
			"assets/chunk.32858.7f3a.js": () => `var Na=["1.0.0","17.2.1","18.0.0","18.1.0"];x.chartConfigVersions=()=>Na;`,
		}, { ...props, portal: PORTAL, isPortal: true });
		const p = await portalProfile(ctx);
		expect(p.chart).toMatchObject({ version: "18.1.0", estimated: false });
		expect(p.fields["chart.version"].source).toContain("chunk.32858.7f3a.js");
	});

	it("the portal_profile tool answers with the profile and the fields it estimated", async () => {
		const { ctx } = fakeCtx({ "/portals/self": () => ({ currentVersion: "2025.1" }) }, { ...props, portal: PORTAL });
		const out: any = await profileOf(ctx);
		expect(out).toMatchObject({ self_version: "2025.1", host: "gis.example.com" });
		expect(out.estimated_fields).toContain("version");
		expect(out.fields["version"].estimated).toBe(true);
	});

	it("a newer portal (12.2) pairs with the newer builders", async () => {
		const p = await profileFor({ version: "12.2" }).run();
		expect(p.exb.version).toBe("1.21.0");
		expect(p.dashboards.version).toBe("5.1.0");
		expect(p.chart.version).toBe("25.1.0");
		expect(p.exb.estimated).toBe(false); // exact row
	});

	it("an older portal (10.9.1) pairs with the older builders", async () => {
		const p = await profileFor({ version: "10.9.1" }).run();
		expect(p.exb.version).toBe("1.5.0");
		expect(p.dashboards.version).toBe("4.20.0");
		expect(p.chart.version).toBe(""); // 4.20 is not in the known-builds table: no schema is invented for it
	});

	it("an unknown portal falls back to the current versions and says they are estimates", async () => {
		const p = await profileFor({}).run();
		expect(p.version).toBeNull();
		expect(p.exb).toMatchObject({ version: "1.21.0", estimated: true });
		expect(p.dashboards).toMatchObject({ version: "5.1.0", estimated: true });
		const block = portalProfileBlock(p);
		expect(block.note).toContain("estimated");
		expect(block.exb.estimated).toBe(true);
		expect(block.source).toContain("portals/self");
	});

	it("a version between two rows takes the nearest one below it, marked as an estimate", async () => {
		expect(nearestRow("11.6")).toEqual({ row: expect.objectContaining({ enterprise: "11.5" }), exact: false });
		const p = await profileFor({ version: "11.6" }).run();
		expect(p.exb).toMatchObject({ version: "1.17.0", estimated: true });
		expect(portalProfileBlock(p).note).toContain("estimated");
	});

	it("a live read wins over the table, and the block reports where each number came from", async () => {
		const p = await profileFor({ version: "11.5", dashboards: "4.33.0", exb: "1.20.0" }).run();
		expect(p.dashboards).toMatchObject({ version: "4.33.0", estimated: false });
		expect(p.exb).toMatchObject({ version: "1.20.0", estimated: false });
		const block = portalProfileBlock(p);
		expect(block).toMatchObject({ version: "11.5", urlKey: "gis_staging", host: "gis.example.com" });
		expect(block.exb.source).toContain("manifest.json");
		expect(block.chart.estimated).toBe(true); // the chart list was not read in this fixture
	});
});
