import { describe, expect, it } from "vitest";
import { arrange, color, customTheme, layoutFrom, lightness, type Placed, shares, splashScreen } from "../../src/tools/portal_app/dashboard-layout";
import { app } from "../../src/tools/portal_app/handler";
import { fakeCtx, ID, silence, SVC, USER } from "../helpers";

// The element shapes, how they nest, the theme resource and the splash panel are those of 280 public 5.x dashboards
// (and 70 custom themes) read on ArcGIS Online in 2026-12; see dashboard-layout.ts.
const MAP = "c".repeat(32);
const NEW = "d".repeat(32);
const placed = (types: string[]): Placed[] => types.map((type, i) => ({ id: `w${i}`, name: `${type} ${i}`, type: type as any, main: type === "map" }));

/** Every element of a layout, flattened, with its parent's type. */
function elements(layout: any) {
	const out: { el: any; parent: any | null }[] = [];
	const visit = (el: any, parent: any | null) => { out.push({ el, parent }); (el.elements ?? []).forEach((k: any) => visit(k, el)); };
	visit(layout.rootElement, null);
	return out;
}
const leaves = (layout: any) => elements(layout).filter((x) => x.el.type === "itemLayoutElement").map((x) => x.el.id);

describe("dashboard layout: a tree written out", () => {
	it("rows, columns and tabs become stacks and a tabbed panel, with sizes as shares that add up to 1", () => {
		const layout = layoutFrom({ rows: [{ size: 14, columns: [0, 1, 2, 3] },
			{ size: 86, columns: [{ widget: 4, size: 65 }, { size: 35, rows: [5, { tabs: [6, { widget: 7, tab: "All rows" }] }] }] }] },
		placed(["indicator", "indicator", "indicator", "gauge", "map", "bar", "list", "table"]));
		expect(layout.type).toBe("dockingLayout");
		const root: any = layout.rootElement;
		expect(root).toMatchObject({ width: 1, height: 1, type: "stackLayoutElement", orientation: "row" });
		const [strip, body] = root.elements;
		expect(strip).toMatchObject({ width: 1, height: 0.14, type: "stackLayoutElement", orientation: "col" });
		expect(strip.elements.map((e: any) => [e.width, e.height, e.id])).toEqual([[0.25, 1, "w0"], [0.25, 1, "w1"], [0.25, 1, "w2"], [0.25, 1, "w3"]]);
		expect(body).toMatchObject({ height: 0.86, orientation: "col" });
		expect(body.elements[0]).toEqual({ width: 0.65, height: 1, type: "itemLayoutElement", id: "w4" });
		const side = body.elements[1];
		expect(side).toMatchObject({ width: 0.35, height: 1, type: "stackLayoutElement", orientation: "row" });
		expect(side.elements[1]).toMatchObject({ width: 1, height: 0.5, type: "tabsLayoutElement" });
		expect(side.elements[1].elements).toEqual([{ width: 1, height: 1, tabName: "list 6", type: "itemLayoutElement", id: "w6" },
			{ width: 1, height: 1, tabName: "All rows", type: "itemLayoutElement", id: "w7" }]);
		expect(Object.keys(strip).sort()).toEqual(["elements", "height", "id", "orientation", "type", "width"]);
		expect(Object.keys(side.elements[1]).sort()).toEqual(["elements", "height", "id", "type", "width"]);
		expect(leaves(layout)).toEqual(["w0", "w1", "w2", "w3", "w4", "w5", "w6", "w7"]);
	});

	it("nests the way real dashboards do: groups under tabs and inside groups, never a plain stack there", () => {
		const layout = layoutFrom({ tabs: [{ tab: "Overview", columns: [0, { rows: [1, 2] }] }, 3] }, placed(["map", "pie", "bar", "table"]));
		const root: any = layout.rootElement;
		expect(root.type).toBe("tabsLayoutElement");
		expect(root.elements[0]).toMatchObject({ type: "groupLayoutElement", orientation: "col", tabName: "Overview", width: 1, height: 1 });
		expect(root.elements[0].elements[1]).toMatchObject({ type: "groupLayoutElement", orientation: "row" });
		expect(root.elements[0].elements[1].tabName).toBeUndefined();
		for (const { el, parent } of elements(layout)) {
			if (parent?.type === "tabsLayoutElement") expect(["itemLayoutElement", "groupLayoutElement"]).toContain(el.type);
			if (parent?.type === "groupLayoutElement") expect(["itemLayoutElement", "groupLayoutElement"]).toContain(el.type);
		}
		const grouped: any = layoutFrom({ columns: [0, { group: true, rows: [1, 2] }] }, placed(["map", "indicator", "indicator"])).rootElement;
		expect(grouped.elements[1].type).toBe("groupLayoutElement");
		// a tabbed panel never sits inside another one or inside a group
		expect(() => layoutFrom({ tabs: [0, { tabs: [1, 2] }] }, placed(["map", "pie", "bar"]))).toThrow(/tabs cannot go inside other tabs/);
		expect(() => layoutFrom({ rows: [0, { group: true, columns: [1, { tabs: [2, 3] }] }] }, placed(["map", "pie", "bar", "list"])))
			.toThrow(/tabs cannot go inside a group/);
	});

	it("every widget goes in exactly once, and a bad layout says where it is wrong", () => {
		const w = placed(["map", "pie", "table"]);
		expect(() => layoutFrom({ rows: [0, 1] }, w)).toThrow(/layout leaves out 2 \(table 2\)/);
		expect(() => layoutFrom({ rows: [0, 1, 1, 2] }, w)).toThrow(/layout\.rows\[2\]: widget 1 \(pie 1\) is placed twice/);
		expect(() => layoutFrom({ rows: [0, 1, 7] }, w)).toThrow(/7 is not a widget: use its number in widgets, 0 to 2/);
		expect(() => layoutFrom({ rows: [0, { columns: [] }] }, w)).toThrow(/layout\.rows\[1\]\.columns: a list of at least one entry/);
		expect(() => layoutFrom({ rows: [0, 1], columns: [2] }, w)).toThrow(/exactly one of widget, rows, columns, tabs/);
		expect(() => layoutFrom({ rows: [{ widget: 0, size: -1 }, 1, 2] }, w)).toThrow(/size must be a number above 0/);
		expect(() => layoutFrom({ rows: [0, { tabs: [1] }, 2] }, w)).toThrow(/two or more entries/);
		expect(() => layoutFrom("grid", w)).toThrow(/give a widget's number/);
	});

	it("shares: given sizes keep their proportions, the others take the average, and they add up to exactly 1", () => {
		expect(shares([undefined, undefined, undefined])).toEqual([0.3333, 0.3333, 0.3334]);
		expect(shares([30, 70])).toEqual([0.3, 0.7]);
		expect(shares([1, 2, undefined])).toEqual([0.2222, 0.4444, 0.3334]);
		expect(shares([14, 86, 5]).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
	});
});

describe("dashboard layout: named arrangements", () => {
	const types = ["map", "indicator", "indicator", "gauge", "pie", "bar", "list", "table", "details"];
	const w = placed(types);
	const rects = (layout: any) => {
		const out = new Map<string, { x: number; y: number; w: number; h: number }>();
		const walk = (e: any, x: number, y: number, wd: number, h: number) => {
			if (e.type === "itemLayoutElement") { out.set(e.id, { x, y, w: wd, h }); return; }
			if (e.type === "tabsLayoutElement") { e.elements.forEach((k: any) => walk(k, x, y, wd, h)); return; }
			let off = 0;
			for (const k of e.elements) {
				if (e.orientation === "col") { walk(k, x + off * wd, y, wd * k.width, h); off += k.width; } else { walk(k, x, y + off * h, wd, h * k.height); off += k.height; }
			}
		};
		walk(layout.rootElement, 0, 0, 1, 1);
		return out;
	};

	it("each one places every widget once, in a valid tree", () => {
		for (const kind of ["numbers_top", "map_focus", "report", "tabs"] as const) {
			for (const set of [types, ["indicator", "pie"], ["map"], ["table", "list"], ["indicator", "indicator"], ["map", "indicator"]]) {
				const ws = placed(set);
				const layout = layoutFrom(arrange(kind, ws), ws);
				expect(leaves(layout).sort(), `${kind} ${set.join(",")}`).toEqual(ws.map((x) => x.id).sort());
				for (const { el } of elements(layout)) {
					if (el.elements && el.orientation) expect(el.elements.reduce((s: number, k: any) => s + (el.orientation === "col" ? k.width : k.height), 0)).toBeCloseTo(1, 6);
				}
			}
		}
	});

	it("numbers_top: a thin strip of the numbers across the top, the map the biggest thing under it", () => {
		const r = rects(layoutFrom(arrange("numbers_top", w), w));
		for (const id of ["w1", "w2", "w3"]) expect(r.get(id)).toMatchObject({ y: 0, h: 0.13 });
		expect(r.get("w1")!.w).toBeCloseTo(1 / 3, 3);
		const map = r.get("w0")!;
		expect(map).toMatchObject({ x: 0, y: 0.13 });
		expect(map.w * map.h).toBeGreaterThan(0.5);
		expect(r.get("w4")!.x).toBeCloseTo(0.62, 4); // the first other widget beside the map, the rest in tabs under it
		expect(r.get("w5")).toEqual(r.get("w8"));
	});

	it("map_focus: the map on 70% of the screen, everything else in the side panel", () => {
		const r = rects(layoutFrom(arrange("map_focus", w), w));
		expect(r.get("w0")).toEqual({ x: 0, y: 0, w: 0.7, h: 1 });
		for (const id of w.slice(1).map((x) => x.id)) expect(r.get(id)!.x).toBeGreaterThanOrEqual(0.7 - 1e-9);
		expect(r.get("w1")!.w).toBeCloseTo(0.15, 4); // numbers two to a line
		// without a map it falls back to the strip-on-top arrangement
		const noMap = placed(["indicator", "pie", "bar", "table"]);
		expect(rects(layoutFrom(arrange("map_focus", noMap), noMap)).get("w0")).toMatchObject({ y: 0, w: 1, h: 0.13 });
	});

	it("report: numbers, then the map and charts two to a row, then the tables in tabs; tabs: one panel of everything else", () => {
		const r = rects(layoutFrom(arrange("report", w), w));
		expect(r.get("w0")!.w).toBeCloseTo(0.5, 4);
		expect(r.get("w0")!.y).toBeCloseTo(r.get("w4")!.y, 6); // the map and the pie share a row
		expect(r.get("w6")).toEqual(r.get("w7")); // list and table share a tabbed panel
		expect(r.get("w6")!.y).toBeGreaterThan(r.get("w5")!.y);
		const t = layoutFrom(arrange("tabs", w), w) as any;
		expect(t.rootElement.elements[1].type).toBe("tabsLayoutElement");
		expect(t.rootElement.elements[1].elements).toHaveLength(6);
	});
});

describe("dashboard colours", () => {
	it("a custom theme has the shape of a real themes/user.json, derived from a few colours", () => {
		const t = customTheme({ brand: "#E63946", panel: "#14213d", background: "#0b132b", corners: "round", spacing: "compact", font: "Roboto" });
		expect(Object.keys(t).sort()).toEqual(["colorScheme", "corners", "fontFamily", "headingFontFamily", "headingScaleFactor", "spacing"]);
		expect(t).toMatchObject({ corners: "round", spacing: "compact", fontFamily: "Roboto", headingScaleFactor: 1 });
		const c = t.colorScheme;
		expect(c).toMatchObject({ id: "custom-theme", type: "custom", mode: "dark", brandColor: "#e63946", backgroundColor: "#0b132b",
			foregroundColor1: "#14213d", textColor1: "#ffffff", panelHeaderBackgroundColor: "#14213d", panelHeadingTextColor: "#ffffff" });
		// the 38 keys the fullest themes read carry, every one a colour but the three that name the scheme
		expect(Object.keys(c)).toHaveLength(38);
		for (const [k, v] of Object.entries(c)) if (!["id", "type", "mode"].includes(k)) expect(v, k).toMatch(/^#[0-9a-f]{6}$/);
		expect(lightness(c.foregroundColor2)).toBeLessThan(lightness(c.foregroundColor1)); // the deeper steps go darker
		expect(lightness(c.brandHoverColor)).toBeGreaterThan(lightness(c.brandColor)); // on dark, hover lightens
	});

	it("the mode follows the panels; defaults are the commonest real values; bad colours are named", () => {
		expect(customTheme({}).colorScheme).toMatchObject({ mode: "light", brandColor: "#007ac2", foregroundColor1: "#ffffff", textColor1: "#151515",
			statusDangerColor: "#d83020", statusSuccessColor: "#35ac46" });
		expect(customTheme({ mode: "dark" }).colorScheme).toMatchObject({ brandColor: "#009af2", foregroundColor1: "#1e232d", textColor1: "#ffffff" });
		expect(customTheme({ panel: "#fff" }).colorScheme.mode).toBe("light");
		const light = customTheme({ brand: "#2a9d8f" }).colorScheme;
		expect(lightness(light.brandHoverColor)).toBeLessThan(lightness(light.brandColor)); // on light, hover darkens
		expect(color("#ABC", "x")).toBe("#aabbcc");
		expect(() => customTheme({ brand: "teal" })).toThrow(/colors\.brand must be a colour like #1f6feb/);
		expect(() => customTheme({ corners: "pill" as any })).toThrow(/colors\.corners must be square \| soft \| round/);
	});

	it("the welcome window is the splash panel real dashboards save", () => {
		expect(splashScreen({ title: "Welcome", subtitle: "Live", text: "First <b>line</b>\nsame paragraph\n\nSecond", button: "Get started" },
			"https://x.example/logo.png")).toEqual({ dashboardItemType: "panel", type: "splashScreen", title: "Welcome", subtitle: "Live",
			content: "<p>First &lt;b&gt;line&lt;/b&gt;<br />same paragraph</p><p>Second</p>", dismissButtonLabel: "custom",
			dismissButtonCustomLabel: "Get started", headerLayout: "horizontal", logoImageURL: "https://x.example/logo.png", logoSize: "small",
			dontShowAgainOption: true });
		expect(splashScreen({ text: "Hi", once: false })).toMatchObject({ dismissButtonLabel: "ok", dontShowAgainOption: false });
		expect(() => splashScreen({})).toThrow(/welcome needs a title or text/);
	});
});

describe("portal_app: a dashboard that is not the default three columns", () => {
	const layer = { name: "users", objectIdField: "OBJECTID", displayField: "NAME", geometryType: "esriGeometryPoint", fields: [
		{ name: "OBJECTID", type: "esriFieldTypeOID" }, { name: "NAME", type: "esriFieldTypeString" },
		{ name: "Role", type: "esriFieldTypeString" }, { name: "COST", type: "esriFieldTypeDouble" }] };
	const build = async (args: Record<string, unknown>) => {
		silence();
		const { ctx, calls } = fakeCtx({
			"/portals/self": () => ({ urlKey: "acme", customBaseUrl: "maps.arcgis.com", isPortal: false }),
			[`/content/items/${MAP}`]: () => ({ id: MAP, title: "Parks", type: "Web Map", owner: "jdoe_gis" }),
			[`/content/items/${MAP}/data`]: () => ({ operationalLayers: [{ id: "op-users", title: "Users", url: `${SVC}/0` }] }),
			[`/content/items/${ID}`]: () => ({ id: ID, type: "Feature Service", url: SVC }),
			[SVC]: () => ({ layers: [{ id: 0, name: "users" }] }),
			[`${SVC}/0`]: () => layer,
			[`${SVC}/0/query`]: () => ({ features: [{ attributes: { Role: "owner", n: 5 } }, { attributes: { Role: "user", n: 9 } }] }),
			[`${USER}/addItem`]: () => ({ id: NEW, success: true }),
			[`${USER}/items/${NEW}/addResources`]: () => ({ success: true }),
			[`${USER}/items/${NEW}/delete`]: () => ({ success: true }),
			[`/content/items/${NEW}`]: () => ({ id: NEW, title: "New", type: "Dashboard", owner: "jdoe_gis" }),
		});
		const out: any = await app(ctx, { kind: "dashboard", target: ID, webmap_id: MAP, ...args } as any);
		const add = calls.find((c) => c.url.endsWith("/addItem"))!.params;
		return { out, calls, data: JSON.parse(String(add.text)) };
	};
	const WIDGETS = [{ type: "indicator", title: "Users" }, { type: "indicator", field: "COST", title: "Cost" }, { type: "map" },
		{ type: "pie", field: "Role", title: "Roles" }, { type: "table", title: "All users" }];

	it("arrangement picks the shape; the default is unchanged", async () => {
		const plain = await build({ widgets: WIDGETS });
		// the default columns arrangement now has a hierarchy: a numbers strip over the map, the list and the charts
		expect(plain.data.desktopView.layout.rootElement.elements.length).toBeGreaterThanOrEqual(2);
		expect(plain.out.arrangement).toBe("columns");

		const top = await build({ widgets: WIDGETS, arrangement: "numbers_top" });
		const root = top.data.desktopView.layout.rootElement;
		const ids = top.data.desktopView.widgets.map((x: any) => x.id);
		expect(root.orientation).toBe("row");
		expect(root.elements[0]).toMatchObject({ height: 0.13, orientation: "col" });
		expect(root.elements[0].elements.map((e: any) => e.id)).toEqual([ids[0], ids[1]]);
		expect(root.elements[1].elements[0]).toMatchObject({ id: ids[2], width: 0.62 });
		expect(new Set(leaves(top.data.desktopView.layout))).toEqual(new Set(ids));
		expect(top.out.arrangement).toBe("numbers_top");
	});

	it("layout places the widgets exactly as written, and is checked before anything is created", async () => {
		const { data, out } = await build({ widgets: WIDGETS,
			layout: { columns: [{ size: 30, rows: [{ widget: 0, size: 1 }, { widget: 1, size: 1 }, { widget: 3, size: 3 }] }, { size: 70, rows: [{ widget: 2, size: 70 }, { widget: 4, size: 30 }] }] } });
		const ids = data.desktopView.widgets.map((x: any) => x.id);
		const [left, right] = data.desktopView.layout.rootElement.elements;
		expect(left).toMatchObject({ width: 0.3, orientation: "row" });
		expect(left.elements.map((e: any) => [e.id, e.height])).toEqual([[ids[0], 0.2], [ids[1], 0.2], [ids[3], 0.6]]);
		expect(right.elements.map((e: any) => [e.id, e.height])).toEqual([[ids[2], 0.7], [ids[4], 0.3]]);
		expect(out.arrangement).toBe("custom layout");
		// the widgets still filter each other: the layout only moves them
		expect(data.desktopView.widgets[3].events[0].actions[0].targets.some((t: any) => t.targetId === `${ids[4]}#main`)).toBe(true);

		silence();
		const { ctx, calls } = fakeCtx({ [`/content/items/${ID}`]: () => ({ id: ID, type: "Feature Service", url: SVC }), [SVC]: () => ({ layers: [{ id: 0, name: "users" }] }),
			[`${SVC}/0`]: () => layer, "/portals/self": () => ({}), [`${SVC}/0/query`]: () => ({ features: [] }) });
		await expect(app(ctx, { kind: "dashboard", target: ID, widgets: [{ type: "pie", field: "Role" }, { type: "table" }], layout: { rows: [0] } } as any))
			.rejects.toThrow(/layout leaves out 1 \(Table\)/);
		expect(calls.some((c) => c.url.endsWith("/addItem"))).toBe(false);
	});

	it("colors make a custom theme resource and colour the header; panels take their own colours and caption", async () => {
		const { data, calls, out } = await build({ colors: { brand: "#e63946", panel: "#14213d", header: "#0b132b", header_text: "#fff" },
			widgets: [{ type: "indicator", title: "Users", background: "#1d3557" }, { type: "map" },
				{ type: "pie", field: "Role", background: "#14213D", text_color: "#f1faee", header_background: "#e63946", header_color: "#ffffff", caption: "Share by <role>" }] });
		expect(data.theme).toEqual({ id: "user", type: "resource" });
		const res = calls.find((c) => c.url.endsWith("/addResources"))!;
		expect(res.params).toMatchObject({ resourcesPrefix: "themes", fileName: "user.json" });
		expect(JSON.parse(String((res.file as any).content)).colorScheme).toMatchObject({ mode: "dark", brandColor: "#e63946", foregroundColor1: "#14213d" });
		expect(data.desktopView.header).toMatchObject({ backgroundColor: "#0b132b", textColor: "#ffffff", titleTextColor: "#ffffff" });
		const [users, , pie] = data.desktopView.widgets;
		expect(users.defaultSettings.backgroundColor).toBe("#1d3557");
		expect(users.backgroundColor).toBeUndefined();
		expect(pie).toMatchObject({ backgroundColor: "#14213d", textColor: "#f1faee", headerBackgroundColor: "#e63946", headerTextColor: "#ffffff" });
		expect(pie.topCaption).toContain("Share by role");
		expect(out.theme).toBe("custom");
		await expect(build({ widgets: [{ type: "pie", field: "Role", background: "navy" }] })).rejects.toThrow(/widget background must be a colour/);
	});

	it("defined themes by name; no header; a welcome window", async () => {
		const forest = await build({ widgets: WIDGETS, theme: "forest" });
		expect(forest.data.theme).toEqual({ id: "forest", type: "defined" });
		expect(forest.calls.some((c) => c.url.endsWith("/addResources"))).toBe(false);
		expect(forest.out.theme_note).toBeUndefined();
		// a name written loosely is still that theme
		const loose = await build({ widgets: WIDGETS, theme: " Midnight Blue " });
		expect(loose.data.theme).toEqual({ id: "midnight-blue", type: "defined" });
		expect(loose.out).toMatchObject({ theme: "midnight-blue" });
		expect(loose.out.theme_note).toBeUndefined();
		// a name that is no theme does not stop the dashboard: it is made light, and the answer says so
		const neon = await build({ widgets: WIDGETS, theme: "neon" });
		expect(neon.data.theme).toEqual({ id: "light", type: "defined" });
		expect(neon.out.theme).toBe("light");
		expect(neon.out.theme_note).toMatch(/^theme 'neon' is not a dashboard theme, so light was used\. Themes: light, dark, forest, .*navy; colors makes one of your own\.$/);
		// with colors the theme is the custom one, whatever name came with it
		const custom = await build({ widgets: WIDGETS, theme: "neon", colors: { brand: "#e63946" } });
		expect(custom.out.theme).toBe("custom");
		expect(custom.out.theme_note).toBeUndefined();

		const bare = await build({ widgets: WIDGETS, options: { header: false }, selectors: [{ type: "category", field: "Role" }],
			welcome: { title: "Hello", text: "Read me" } });
		expect(bare.data.desktopView.header).toBeUndefined();
		expect(bare.data.desktopView.sidebar.selectors).toHaveLength(1); // with no header the selector moves to the sidebar
		expect(bare.data.desktopView.splashScreen).toMatchObject({ type: "splashScreen", title: "Hello", content: "<p>Read me</p>" });
	});
});
