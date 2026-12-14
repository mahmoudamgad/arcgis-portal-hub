/**
 * How a dashboard is arranged and coloured when it should not be the default three columns. Everything here is
 * shaped like what 280 public 5.x dashboards on ArcGIS Online held when read in 2026-12:
 * - Layout elements and how they nest: stackLayoutElement {width, height, id, elements, type, orientation} holds
 *   items, stacks, tabs and groups; tabsLayoutElement {width, height, id, elements, type} holds items and groups, each
 *   with a tabName; groupLayoutElement (a stack's keys, plus tabName under tabs) holds items and groups only.
 *   orientation "col" lays children side by side (their widths add up to 1), "row" stacks them (heights add up to 1).
 * - Where things sit varies widely (numbers on top in 61 dashboards, left 27, right 26, bottom 20, mixed 59; the map
 *   anywhere from under a quarter of the screen to all of it; tabs in 86; groups in 45), so the arrangement is a
 *   choice: a named arrangement, or a layout tree written out in full.
 * - A custom theme is the resource themes/user.json {colorScheme {type "custom", mode, brand / background /
 *   foreground / text / border / status / panelHeader colours}, corners, spacing, fonts}: the defaults below are the
 *   most common values of the 45 light and 16 dark custom themes read.
 * - Panels carry their own colours as backgroundColor, textColor, headerBackgroundColor and headerTextColor; the
 *   header as backgroundColor and textColor / titleTextColor; a welcome window is the view's splashScreen panel.
 */
import { ArcGISError } from "../../arcgis";
import type { WidgetSpec } from "./types";

export const ARRANGEMENTS = ["columns", "numbers_top", "map_focus", "report", "tabs"] as const;
export type Arrangement = (typeof ARRANGEMENTS)[number];
/** The themes ArcGIS Dashboards ships (theme {id, type: "defined"}). */
export const DEFINED_THEMES = ["light", "dark", "forest", "daytime-blue", "enhanced-contrast", "meadow", "midnight-blue", "bright-atlas",
	"classic-atlas"] as const;

/** A widget as the layout sees it: its id, the name its tab gets, what it is, and whether it is the main map. */
export type Placed = { id: string; name: string; type: WidgetSpec["type"]; main?: boolean };
/** The layout as it is asked for: a widget's number (its place in `widgets`, from 0), or a container of more. */
export type LayoutNode = number | { widget?: number; rows?: LayoutNode[]; columns?: LayoutNode[]; tabs?: LayoutNode[]; size?: number;
	tab?: string; group?: boolean };

type Node = { kind: "item"; index: number; size?: number; tab?: string }
	| { kind: "rows" | "columns" | "tabs"; children: Node[]; size?: number; tab?: string; group: boolean };

const MAX_DEPTH = 8; // the deepest layout read
const uuid = () => crypto.randomUUID();
const bad = (message: string) => new ArcGISError(message, "bad_argument");

function parse(raw: unknown, widgets: Placed[], seen: Set<number>, depth: number, path: string, within: "stack" | "tabs" | "group"): Node {
	if (depth > MAX_DEPTH) throw bad(`layout${path}: nested deeper than ${MAX_DEPTH} levels.`);
	const place = (index: unknown, size?: number, tab?: string): Node => {
		if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= widgets.length) {
			throw bad(`layout${path}: ${JSON.stringify(index)} is not a widget: use its number in widgets, 0 to ${widgets.length - 1}.`);
		}
		if (seen.has(index)) throw bad(`layout${path}: widget ${index} (${widgets[index].name}) is placed twice.`);
		seen.add(index);
		return { kind: "item", index, size, tab };
	};
	if (typeof raw === "number") return place(raw);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw bad(`layout${path}: give a widget's number, or {rows: [...]}, {columns: [...]} or {tabs: [...]}.`);
	}
	const o = raw as Record<string, unknown>;
	const kinds = (["widget", "rows", "columns", "tabs"] as const).filter((k) => o[k] !== undefined);
	if (kinds.length !== 1) throw bad(`layout${path}: give exactly one of widget, rows, columns, tabs.`);
	const size = o.size === undefined ? undefined : Number(o.size);
	if (size !== undefined && !(size > 0 && Number.isFinite(size))) throw bad(`layout${path}: size must be a number above 0.`);
	const tab = typeof o.tab === "string" && o.tab.trim() ? o.tab.trim().slice(0, 40) : undefined;
	const kind = kinds[0];
	if (kind === "widget") return place(o.widget, size, tab);
	const list = o[kind];
	if (!Array.isArray(list) || !list.length) throw bad(`layout${path}.${kind}: a list of at least one entry.`);
	if (kind === "tabs") {
		// measured: a tabbed panel sits in a stack, never inside another tabbed panel or a group
		if (within !== "stack") throw bad(`layout${path}: tabs cannot go inside ${within === "tabs" ? "other tabs" : "a group"}.`);
		if (list.length < 2) throw bad(`layout${path}.tabs: a tabbed panel needs two or more entries.`);
		return { kind, size, tab, group: false, children: list.map((c, i) => parse(c, widgets, seen, depth + 1, `${path}.tabs[${i}]`, "tabs")) };
	}
	// measured: what sits under tabs or inside a group is itself a group, never a plain stack
	const group = o.group === true || within !== "stack";
	return { kind, size, tab, group,
		children: list.map((c, i) => parse(c, widgets, seen, depth + 1, `${path}.${kind}[${i}]`, group ? "group" : "stack")) };
}

/** The share of each child along its parent: the sizes given, the others taking the average, all adding up to 1. */
export function shares(sizes: (number | undefined)[]): number[] {
	const given = sizes.filter((s): s is number => s !== undefined);
	const fill = given.length ? given.reduce((a, b) => a + b, 0) / given.length : 1;
	const all = sizes.map((s) => s ?? fill);
	const total = all.reduce((a, b) => a + b, 0);
	let left = 1;
	return all.map((s, i) => {
		const share = i === all.length - 1 ? Math.round(left * 10000) / 10000 : Math.round((s / total) * 10000) / 10000;
		left -= share;
		return share;
	});
}

const firstWidget = (n: Node): number => (n.kind === "item" ? n.index : firstWidget(n.children[0]));

function render(n: Node, widgets: Placed[], width: number, height: number, underTabs: boolean): Record<string, unknown> {
	const tab = underTabs ? { tabName: (n.tab ?? widgets[firstWidget(n)].name).slice(0, 40) } : {};
	if (n.kind === "item") return { width, height, ...tab, type: "itemLayoutElement", id: widgets[n.index].id };
	if (n.kind === "tabs") {
		return { width, height, id: uuid(), elements: n.children.map((c) => render(c, widgets, 1, 1, true)), type: "tabsLayoutElement" };
	}
	const across = n.kind === "columns";
	const share = shares(n.children.map((c) => c.size));
	return { width, height, id: uuid(), elements: n.children.map((c, i) => render(c, widgets, across ? share[i] : 1, across ? 1 : share[i], false)),
		type: n.group ? "groupLayoutElement" : "stackLayoutElement", orientation: across ? "col" : "row", ...tab };
}

/**
 * A layout tree -> the dashboard's dockingLayout. Every widget goes in once: a layout that leaves one out, or places
 * one twice, is refused, so a widget is never built and then lost from the screen.
 */
export function layoutFrom(spec: unknown, widgets: Placed[]) {
	const seen = new Set<number>();
	const root = parse(spec, widgets, seen, 0, "", "stack");
	const missing = widgets.map((w, i) => ({ w, i })).filter(({ i }) => !seen.has(i));
	if (missing.length) {
		throw bad(`layout leaves out ${missing.map(({ w, i }) => `${i} (${w.name})`).join(", ")}: every widget goes in the layout once `
			+ "(give a widget mobile: false, or drop it from widgets, if it should not be shown).");
	}
	return { type: "dockingLayout", rootElement: render(root, widgets, 1, 1, false) };
}

// --- named arrangements --------------------------------------------------------------------------------------------

const NUMBERS = new Set<WidgetSpec["type"]>(["indicator", "gauge"]);
const CHARTS = new Set<WidgetSpec["type"]>(["pie", "bar", "line"]);
const STRIP_HEIGHT = 13;
const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
/** One entry is itself; several are a container of them. */
const stacked = (kind: "rows" | "columns" | "tabs", list: LayoutNode[], size?: number): LayoutNode => {
	if (list.length === 1) return size === undefined ? list[0] : (typeof list[0] === "number" ? { widget: list[0], size } : { ...list[0], size });
	return { [kind]: list, ...(size === undefined ? {} : { size }) } as LayoutNode;
};

/**
 * A named arrangement as a layout tree, from what the widgets are:
 * - numbers_top: indicators and gauges in a strip across the top; under it the map with the other widgets beside it
 *   (the first one, then the rest in tabs), or, without a map, the other widgets two to a row.
 * - map_focus: the map on 70% of the screen; a side panel of the numbers (two to a line) over the rest in tabs.
 * - report: the strip of numbers, the map and the charts two to a row, and lists, tables and details in tabs below.
 * - tabs: the strip of numbers over one tabbed panel of everything else.
 */
/**
 * The layout a dashboard opens with when nobody arranged it by hand: the numbers in one row across the top, the map
 * large under them with the list and the details beside it, and the charts in one tab panel under that. The plain three
 * columns put a KPI stack on the left and the charts at the far right with nothing tying them together.
 */
export function hierarchy(widgets: Placed[]): LayoutNode {
	const all = widgets.map((_, i) => i);
	const numbers = all.filter((i) => NUMBERS.has(widgets[i].type));
	const map = all.find((i) => widgets[i].main) ?? all.find((i) => widgets[i].type === "map");
	const lists = all.filter((i) => widgets[i].type === "list" || widgets[i].type === "table");
	const details = all.filter((i) => widgets[i].type === "details");
	const charts = all.filter((i) => CHARTS.has(widgets[i].type));
	const rest = all.filter((i) => i !== map && !numbers.includes(i) && !lists.includes(i) && !details.includes(i) && !charts.includes(i));
	const strip = numbers.length ? [stacked("columns", numbers, numbers.length > 4 ? 14 : 12)] : [];
	const side = [...lists, ...details];
	const under: LayoutNode[] = [
		...(side.length ? [stacked("columns", side, 38) as LayoutNode] : []),
		...(charts.length ? [stacked("tabs", charts, side.length ? 62 : 100)] : []),
	];
	const body: LayoutNode[] = [
		...(map === undefined ? [] : [{ widget: map, size: charts.length || side.length ? 62 : 100 } as LayoutNode]),
		...(under.length ? [stacked("rows", under)] : []),
		...(rest.length ? [stacked("tabs", rest, 30)] : []),
	];
	return stacked("rows", [...strip, ...(body.length ? [stacked("rows", body)] : [])]);
}

export function arrange(kind: Exclude<Arrangement, "columns">, widgets: Placed[]): LayoutNode {
	const all = widgets.map((_, i) => i);
	const numbers = all.filter((i) => NUMBERS.has(widgets[i].type));
	const map = all.find((i) => widgets[i].main) ?? all.find((i) => widgets[i].type === "map");
	const rest = all.filter((i) => i !== map && !numbers.includes(i));
	const strips: LayoutNode[] = chunks(numbers, 6).map((line) => stacked("columns", line, STRIP_HEIGHT));
	const below = (body: LayoutNode | null): LayoutNode => {
		if (body === null) return stacked("rows", strips); // numbers only: the strips share the screen (widget 0 is not "nothing")
		const size = Math.max(40, 100 - STRIP_HEIGHT * strips.length);
		return stacked("rows", [...strips, typeof body === "number" ? { widget: body, size } : { ...body, size }]);
	};
	const side = (list: number[]): LayoutNode | null => (!list.length ? null
		: list.length <= 3 ? stacked("rows", list) : { rows: [{ widget: list[0], size: 45 }, { tabs: list.slice(1), size: 55 }] });
	const grid = (list: number[]): LayoutNode | null => (list.length ? stacked("rows", chunks(list, 2).map((row) => stacked("columns", row))) : null);

	if (kind === "map_focus" && map !== undefined) {
		const lines: LayoutNode[] = chunks(numbers, 2).map((line) => stacked("columns", line, 14));
		const panel = rest.length ? [stacked("tabs", rest, Math.max(30, 100 - 14 * lines.length))] : [];
		const sidebar = [...lines, ...panel];
		return sidebar.length ? { columns: [{ widget: map, size: 70 }, stacked("rows", sidebar, 30)] } : map;
	}
	if (kind === "tabs") return below(rest.length || map !== undefined ? stacked("tabs", [...(map === undefined ? [] : [map]), ...rest]) : null);
	if (kind === "report") {
		const visual = [...(map === undefined ? [] : [map]), ...rest.filter((i) => CHARTS.has(widgets[i].type))];
		const tabular = rest.filter((i) => !CHARTS.has(widgets[i].type));
		const rows: LayoutNode[] = chunks(visual, 2).map((row) => stacked("columns", row));
		const body: LayoutNode[] = [...rows.map((r) => (tabular.length ? (typeof r === "number" ? { widget: r, size: 65 / rows.length } : { ...r, size: 65 / rows.length }) : r)),
			...(tabular.length ? [stacked("tabs", tabular, rows.length ? 35 : 100)] : [])];
		return below(body.length ? stacked("rows", body) : null);
	}
	// numbers_top (and map_focus without a map)
	if (map === undefined) return below(grid(rest));
	const beside = side(rest);
	return below(beside === null ? map : { columns: [{ widget: map, size: 62 }, typeof beside === "number" ? { widget: beside, size: 38 } : { ...beside, size: 38 }] });
}

// --- colours -------------------------------------------------------------------------------------------------------

export type Colors = { mode?: "light" | "dark"; brand?: string; background?: string; panel?: string; text?: string; header?: string;
	header_text?: string; corners?: "square" | "soft" | "round"; spacing?: "default" | "compact" | "spacious"; font?: string };

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
/** "#abc" or "#aabbcc" -> "#aabbcc"; anything else is refused by name. */
export function color(value: unknown, what: string): string {
	const v = String(value ?? "").trim();
	if (!HEX.test(v)) throw bad(`${what} must be a colour like #1f6feb.`);
	return (v.length === 4 ? `#${[...v.slice(1)].map((c) => c + c).join("")}` : v).toLowerCase();
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c: number[]) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
/** `hex` moved toward `other` by amount (0 = hex, 1 = other). */
export const mix = (hex: string, other: string, amount: number) => toHex(rgb(hex).map((v, i) => v + (rgb(other)[i] - v) * amount));
/** Perceived lightness, 0 (black) to 1 (white): which of black or white reads on a colour. */
export const lightness = (hex: string) => { const [r, g, b] = rgb(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
const readableOn = (hex: string) => (lightness(hex) > 0.6 ? "#151515" : "#ffffff");

/** The most common values of the custom themes read: 45 light, 16 dark. */
const LIGHT = { brand: "#007ac2", background: "#f7f7f7", panel: "#ffffff", text: "#151515", inverse: "#ffffff", info: "#00619b", success: "#35ac46",
	successHover: "#1a6324", successPress: "#0d3f14", warning: "#edd317", warningHover: "#c26b00", warningPress: "#9a5b10", danger: "#d83020",
	dangerHover: "#a82b1e", dangerPress: "#7c1d13" };
const DARK = { brand: "#009af2", background: "#2a2f39", panel: "#1e232d", text: "#ffffff", inverse: "#151515", info: "#00a0ff", success: "#36da43",
	successHover: "#6df278", successPress: "#9df2a3", warning: "#ffc900", warningHover: "#ffaf4f", warningPress: "#ffc47d", danger: "#fe583e",
	dangerHover: "#fe7863", dangerPress: "#fe9989" };

/**
 * A custom theme (the dashboard's resource themes/user.json) from a few colours: the brand colour, the page
 * background, the panels and the text. The mode follows the panels unless given; every other colour of the scheme is
 * derived from these (hover and press shades, the three foreground / text / border steps, the panel headers).
 */
export function customTheme(c: Colors) {
	const given = { brand: c.brand && color(c.brand, "colors.brand"), background: c.background && color(c.background, "colors.background"),
		panel: c.panel && color(c.panel, "colors.panel"), text: c.text && color(c.text, "colors.text") };
	const surface = given.panel ?? given.background;
	const mode = c.mode ?? (surface ? (lightness(surface) < 0.5 ? "dark" : "light") : "light");
	if (mode !== "light" && mode !== "dark") throw bad("colors.mode must be light | dark.");
	const base = mode === "dark" ? DARK : LIGHT;
	const dark = mode === "dark";
	const brand = given.brand ?? base.brand;
	const panel = given.panel ?? (given.background ? mix(given.background, dark ? "#000000" : "#ffffff", dark ? 0.25 : 0.6) : base.panel);
	const background = given.background ?? (given.panel ? mix(given.panel, dark ? "#ffffff" : "#000000", dark ? 0.06 : 0.04) : base.background);
	const text = given.text ?? readableOn(panel);
	// the two deeper steps of a panel go darker in both modes, by about as much as in the themes read
	const [step2, step3] = dark ? [0.4, 0.8] : [0.05, 0.09];
	const deeper = (amount: number) => mix(panel, "#000000", amount);
	const edge = (amount: number) => mix(panel, text, amount);
	const shade = (hex: string, amount: number) => mix(hex, dark ? "#ffffff" : "#000000", amount);
	const info = given.brand ? brand : base.info;
	return { colorScheme: { id: "custom-theme", type: "custom", mode, brandColor: brand, brandHoverColor: shade(brand, 0.2), brandPressColor: shade(brand, 0.4),
		backgroundColor: background, foregroundColor1: panel, foregroundColor2: deeper(step2), foregroundColor3: deeper(step3),
		textColor1: text, textColor2: mix(text, panel, 0.25), textColor3: mix(text, panel, 0.42), textInverseColor: readableOn(text),
		textLinkColor: given.brand ? shade(brand, dark ? 0.15 : 0.2) : base.info, borderColor1: edge(0.22), borderColor2: edge(0.17), borderColor3: edge(0.12),
		borderInputColor: edge(0.42), statusInfoColor: info, statusInfoHoverColor: shade(info, 0.2), statusInfoPressColor: shade(info, 0.4),
		statusSuccessColor: base.success, statusSuccessHoverColor: base.successHover, statusSuccessPressColor: base.successPress,
		statusWarningColor: base.warning, statusWarningHoverColor: base.warningHover, statusWarningPressColor: base.warningPress,
		statusDangerColor: base.danger, statusDangerHoverColor: base.dangerHover, statusDangerPressColor: base.dangerPress,
		panelHeaderBackgroundColor: panel, panelHeadingTextColor: text, panelHeaderActionTextColor: mix(text, panel, 0.42),
		panelHeaderActionTextColorPress: text, panelHeaderActionBackgroundColor: panel, panelHeaderActionBackgroundColorHover: deeper(step2),
		panelHeaderActionBackgroundColorPress: deeper(step3) },
	corners: oneOf(c.corners, ["square", "soft", "round"], "colors.corners") ?? "soft",
	spacing: oneOf(c.spacing, ["default", "compact", "spacious"], "colors.spacing") ?? "default",
	fontFamily: font(c.font), headingFontFamily: font(c.font), headingScaleFactor: 1 };
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T | undefined {
	if (value === undefined || value === null) return undefined;
	if (!allowed.includes(value as T)) throw bad(`${what} must be ${allowed.join(" | ")}.`);
	return value as T;
}
/** A font family by name; the dashboard falls back to its own when the viewer does not have it. */
const font = (name: unknown) => (typeof name === "string" && /^[\w .'-]{2,40}$/.test(name.trim()) ? name.trim() : "Avenir Next");

/** A panel's own colours, as widgets carry them; an indicator's background lives in its value settings. */
export function panelLook(w: any, spec: Pick<WidgetSpec, "background" | "text_color" | "header_background" | "header_color">): void {
	const background = spec.background === undefined ? undefined : color(spec.background, "widget background");
	if (background) {
		if (w.type === "indicatorWidget") {
			for (const key of ["defaultSettings", "belowReferenceSettings"]) if (w[key]) w[key].backgroundColor = background;
		} else w.backgroundColor = background;
	}
	if (spec.text_color !== undefined) w.textColor = color(spec.text_color, "widget text_color");
	if (spec.header_background !== undefined) w.headerBackgroundColor = color(spec.header_background, "widget header_background");
	if (spec.header_color !== undefined) w.headerTextColor = color(spec.header_color, "widget header_color");
}

export type Welcome = { title?: string; subtitle?: string; text?: string; button?: string; once?: boolean };
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The window shown when the dashboard opens (the view's splashScreen panel): a title, text, and a button to go on. */
export function splashScreen(w: Welcome, logo?: string) {
	const text = String(w.text ?? "").trim();
	if (!w.title && !text) throw bad("welcome needs a title or text.");
	return { dashboardItemType: "panel", type: "splashScreen", ...(w.title ? { title: String(w.title).slice(0, 200) } : {}),
		...(w.subtitle ? { subtitle: String(w.subtitle).slice(0, 200) } : {}),
		content: text.split(/\n\s*\n/).filter(Boolean).map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br />")}</p>`).join(""),
		dismissButtonLabel: w.button ? "custom" : "ok", ...(w.button ? { dismissButtonCustomLabel: String(w.button).slice(0, 40) } : {}),
		headerLayout: "horizontal", ...(logo ? { logoImageURL: logo } : {}), logoSize: "small", dontShowAgainOption: w.once !== false };
}
