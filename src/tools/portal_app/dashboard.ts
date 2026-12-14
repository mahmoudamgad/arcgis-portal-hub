/**
 * ArcGIS Dashboards from a hosted layer and/or a web map, written in the current schema (5.1.0 on ArcGIS Online,
 * 2026-10). Every widget below is shaped like the same widget in real 5.1.0 dashboards read from ArcGIS Online:
 * desktopView.widgets + a dockingLayout of nested stackLayoutElements whose leaves carry the widget ids. Data comes
 * from {type: "layerDataSource", itemId, layerId}: a Feature Service item + its numeric layer id, or a web map +
 * the operational layer's id (then selections follow the map). Pie colours need the real category values, so they
 * are read from the layer when the dashboard is made.
 * Interactive by default, wired like the Actions tab wires them (events -> filter / zoom, targets "<widget id>#main" or
 * "<map widget id>#<operational layer id>"): selecting in a chart, list or table filters the other widgets and the
 * map and zooms to it; selecting on the map or moving it filters the widgets. Widgets can share a tabbed panel
 * (tabsLayoutElement), carry their own filter (filterGroup of equal / is_in rules on text fields), and bar / line
 * charts on a date field bin by day, month or year (binTemporalData), all as in real 5.x dashboards.
 * style=executive gives the look of a hand-made operations dashboard (read from one on ArcGIS Online, 2026-10): the
 * navy custom theme (resource themes/user.json, theme {id: "user", type: "resource"}), indicators on dark panels with
 * an icon, donuts with outside labels and an "Other" slice, smooth area lines. A list can show one row per value of a
 * field with its totals: an Arcade data expression (arcadeDataSourceItems, GroupBy over FeatureSetByPortalItem) that
 * the other widgets filter and are filtered by through fieldMap. More maps (a heatmap, say) move with the main one.
 * Also as real dashboards save them: selectors (category / date presets or calendar / number, in the header or a sidebar)
 * that filter every widget and the map; gauges; indicators compared with a reference (last year, a target group);
 * bar and line charts split into stacked series with target lines and bands; table cells and list rows coloured by a
 * condition (Arcade advanced formatting); header menu links. Filters take numbers and dates too (filters.ts).
 * Widgets and selectors may each read their own layer (target / layer per widget: another item, or another layer of the
 * web map), as dashboards allow. Across layers, actions follow the Actions tab's rules: a target on another layer is
 * filtered through a field both layers have (the same name, or paired in links: fieldMap source -> target), and
 * selecting a polygon on the map filters the other layers' widgets by geometry (what lies inside it).
 * The arrangement, the colours and the welcome window are chosen per dashboard (dashboard-layout.ts): a named
 * arrangement or a layout tree in place of the three columns, a custom theme from a few colours, panels with their
 * own colours and caption, a header with its own colours or none at all.
 * mobile=true adds a mobileView next to desktopView, shaped like the mobile views of 14 public dashboards read from
 * ArcGIS Online (2026-11, schema 5.1.0 and 5.2.0): {type: "mobile", widgets, settings, layout, header, drawer}. Its
 * widgets are copies under their own ids (what "copy from desktop" makes), wired among themselves; elementMappings
 * maps each desktop id to its mobile copy; the layout is one column (a "row" stack whose heights add up to 1) of
 * items, side-by-side "col" stacks and a tabsLayoutElement; selectors sit in drawer {dashboardItemType: "panel",
 * type: "drawer", selectors} and the mobile header has none; the item gets the "Mobile" type keyword (13 of the 14
 * had it, none of 34 dashboards without a mobile view did).
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { itemCard } from "../shared/format";
import { esc } from "../../pages/credit";
import { addItem, addResource, orgHome, orRemove, portalSelf } from "../shared/items";
import { base, requireId, resolveLayerUrl } from "../shared/lookup";
import { arrange, color, customTheme, DEFINED_THEMES, hierarchy, layoutFrom, panelLook, type Placed, splashScreen } from "./dashboard-layout";
import { arcadeTest, filterRule, filterSql, widgetFilter } from "./filters";
import type { AppArgs, COLUMNS, PERIODS, SelectorSpec, WidgetSpec } from "./types";
import { EXB_ONLY, ICONS } from "./types";
import { portalProfile, portalProfileBlock } from "./profile";

export { widgetFilter };

const PALETTE = [[0, 122, 194], [53, 172, 70], [237, 81, 81], [252, 146, 31], [148, 103, 189], [23, 190, 207],
	[214, 39, 140], [140, 86, 75], [188, 189, 34], [127, 127, 127], [31, 119, 180], [255, 187, 120]];
const SYSTEM = /^(objectid|fid|globalid|shape__?(area|length)|shape|created_(user|date)|last_edited_(user|date)|creationdate|creator|editdate|editor)$/i;
const font = (weight = "normal", size?: number) => ({ family: "inherit", ...(size ? { size } : {}), style: "normal", weight });
const text = (angle = 0, weight = "normal", size?: number) => ({ type: "esriTS", angle, font: font(weight, size) });
const fill = (c: number[], outline = c, width = 1) => ({ type: "esriSFS", style: "esriSFSSolid", color: [...c, 255],
	outline: { type: "esriSLS", style: "esriSLSSolid", color: [...outline, 255], width } });
const NUMBER = { name: "value", prefix: true, style: "decimal", useGrouping: true, maximumFractionDigits: 1 };

/** How widgets look: classic (the editor's defaults) or executive. */
export type Look = { exec: boolean; panel?: string };
const CLASSIC: Look = { exec: false };
const EXEC_PALETTE = [[250, 204, 21], [0, 191, 255], [53, 172, 70], [252, 146, 31], [158, 85, 156], [20, 158, 206], [219, 124, 0],
	[84, 153, 77], [107, 107, 214], [181, 71, 121], [60, 175, 153], [183, 129, 74]];
const EXEC_PANEL = "#1e232d";
const hex = (c: number[]) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** The navy theme of the executive look, saved as the dashboard's resource themes/user.json. */
export const NAVY_THEME = { colorScheme: { id: "light", type: "custom", mode: "dark", brandColor: "#009af2", brandHoverColor: "#40b9ff",
	brandPressColor: "#80d1ff", backgroundColor: "rgb(42, 47, 57)", foregroundColor1: EXEC_PANEL, foregroundColor2: "rgb(18, 23, 33)",
	foregroundColor3: "rgb(6, 11, 21)", textColor1: "#ffffff", textColor2: "#bfbfbf", textColor3: "#9e9e9e", textInverseColor: "#141414",
	textLinkColor: "#00a0ff", borderColor1: "rgb(84, 89, 99)", borderColor2: "rgb(72, 77, 87)", borderColor3: "rgb(60, 65, 75)",
	borderInputColor: "rgb(90, 95, 105)", statusInfoColor: "#00a0ff", statusInfoHoverColor: "#40b9ff", statusInfoPressColor: "#80d1ff",
	statusSuccessColor: "#36da43", statusSuccessHoverColor: "#6df278", statusSuccessPressColor: "#9df2a3", statusWarningColor: "#f89927",
	statusWarningHoverColor: "#ffaf4f", statusWarningPressColor: "#ffc47d", statusDangerColor: "#fe583e", statusDangerHoverColor: "#fe7863",
	statusDangerPressColor: "#fe9989", panelHeaderBackgroundColor: EXEC_PANEL, panelHeadingTextColor: "#ffffff",
	panelHeaderActionTextColor: "#9e9e9e", panelHeaderActionTextColorPress: "#ffffff", panelHeaderActionBackgroundColor: EXEC_PANEL,
	panelHeaderActionBackgroundColorHover: "rgb(18, 23, 33)", panelHeaderActionBackgroundColorPress: "rgb(6, 11, 21)" },
	corners: "round", spacing: "default", fontFamily: "Avenir Next", headingFontFamily: "Avenir Next", headingScaleFactor: 1 };

const ICON_PATHS: Record<(typeof ICONS)[number], string> = {
	person: "M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z",
	people: "M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 "
		+ "6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 "
		+ "3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z",
	billboard: "M3 4h18v11H3zM11 15h2v5h-2z",
	screen: "M3 4h18v12H3zm2 2v8h14V6zM8 18h8v2H8z",
	check: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1 14-4-4 1.4-1.4 2.6 2.6 5.6-5.6L18 9z",
	pin: "M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z",
	chart: "M4 20h16v2H4zM6 10h3v8H6zm5-6h3v14h-3zm5 9h3v5h-3z",
	alert: "M1 21h22L12 2zm12-3h-2v-2h2zm0-4h-2v-4h2z",
	building: "M4 22V2h12v6h4v14h-7v-4h-2v4zm3-16v2h2V6zm4 0v2h2V6zM7 10v2h2v-2zm4 0v2h2v-2zm6 2v2h2v-2zM7 14v2h2v-2zm4 0v2h2v-2zm6 2v2h2v-2z",
};

/** An indicator icon: a ready one by name in the value's colour, or an <svg> of your own (no scripts or handlers). */
export function iconSvg(icon: string, color: string): string {
	const named = ICON_PATHS[icon as (typeof ICONS)[number]];
	if (named) {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="100%" height="100%" fill="${color}"><path d="${named}"/></svg>`;
	}
	const svg = icon.trim();
	if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>\s*$/i.test(svg) || svg.length > 8000
		|| /<\s*(script|foreignObject|iframe)|\son\w+\s*=|javascript:|href\s*=/i.test(svg)) {
		throw new ArcGISError(`icon must be one of ${ICONS.join(", ")}, or a plain <svg>...</svg> (no scripts, handlers or links).`,
			"bad_argument");
	}
	return svg;
}

export const WIDGET_HELP = {
	map: "The web map (needs webmap_id); point_zoom_scale = how close it zooms to a selected point (default 1500).",
	indicator: "One number: statistic (count | sum | avg | min | max) of field; compare_to = the rows it is compared with "
		+ "(green / red only when higher_is_better says which way is better; otherwise neutral; compare_text under it).",
	gauge: "A progress gauge: statistic of field between min (default 0) and max (default: today's value over every row).",
	pie: "Share of each value of field (count, or statistic of value_field).",
	bar: "Bars per value of field (count, or statistic of value_field).",
	line: "Line per value of field (count, or statistic of value_field).",
	list: "Features listed by field, plus fields under it; or with group_by, one row per value of a field with its totals (values).",
	table: "A table of fields (default: the first five). list / table: sort_by \"FIELD desc\"; highlight = [{field, when, color, "
		+ "background}] colours a table cell or a list row whose field meets the condition.",
	details: "The selected feature's details.",
	legend: "The map's legend.",
	text: "Rich text (text).",
	embed: "A web page shown inside the dashboard (url, https): an Experience Builder app, a video...",
	mobile: "mobile = true adds a phone view to the same dashboard (shown on phones in place of the desktop layout): copies of "
		+ "the widgets, filtering each other the same way, in one column: indicators and gauges two to a line on top (the first "
		+ "four), the map under them, every other widget a tab of one panel (tab name = its tab or title); selectors open from a "
		+ "drawer. A widget with mobile: false is left out of the phone view (a wide table, say).",
	every_widget: "filter = {FIELD: value | [values] | {op, value, unit}} (op = | != | > | >= | <= | in | not_in | not_null on text and "
		+ "numbers; last | before_last (value + unit hour|day|month|year) | this_year | last_year on dates); column = left | center | right; tab = a tab name "
		+ "(widgets of a column with a tab share one tabbed panel); color = #rrggbb (indicator value, bar/line series); "
		+ "period = day | month | year for bar/line on a date field; rotated = bar/line down the side; icon = an indicator icon.",
	charts: "pie/bar/line: labels shows the values. bar/line: split_by = a series per value of a second field, stacked = side | "
		+ "stacked | percent, lines = [{value, to?, label, color}] target lines or bands.",
	selectors: "selectors = [{type: category | date | number, field, title}] filter the whole dashboard and the map: category "
		+ "(multiple, display dropdown | buttons), date (presets [{label, last, unit}] as buttons, or display calendar), number "
		+ "(operator >= | <= | =, min, max, step). selectors_at = header | sidebar (sidebar_title).",
	header: "subtitle, logo_url, logo_link, menu_links [{label, url}].",
	more_maps: "A map widget with its own webmap_id (a heatmap, say) moves with the dashboard's main map.",
	styles: "style=executive: dark panels, indicator icons, donuts with outside labels and an Other slice, smooth area lines, "
		+ "the navy theme. theme = light | dark | navy.",
};

type Source = { type: "layerDataSource"; itemId: string; layerId: string | number };
/**
 * A data layer: its URL, how widgets read it, its definition, the map it came through, and its portal item. key (the
 * URL) says which widgets read the same layer, whichever way they reach it.
 */
export type Layer = { url: string; source: Source; info: any; mapId: string | null; item?: { id: string; layer: number } | null; key?: string;
	/** The layer's renderer as the web map draws it: a web map layer's colours are in the web map, not the service. */
	renderer?: any };
const keyOf = (l: Layer) => l.key ?? String(l.url).replace(/\/+$/, "").toLowerCase();

const uuid = () => crypto.randomUUID();
const widget = (type: string, name: string) => ({ id: uuid(), dashboardItemType: "widget", name, noDataState: {},
	noFilterState: {}, focusModeEnabled: false, type });
const dataset = (source: Source, extra: Record<string, unknown>) => ({ type: "serviceDataset", name: "main", dataSource: source,
	groupByFields: [], orderByFields: [], statisticDefinitions: [], maxFeatures: 1000, outFields: ["*"],
	returnDistinctValues: false, allowSourceDownload: false, allowSummaryDownload: false, ...extra });
const DATE_TYPES = new Set(["esriFieldTypeDate", "esriFieldTypeDateOnly", "esriFieldTypeTimestampOffset"]);
const NUMERIC_TYPES = new Set(["esriFieldTypeDouble", "esriFieldTypeSingle", "esriFieldTypeSmallInteger", "esriFieldTypeInteger"]);
const BINS: Record<(typeof PERIODS)[number], { unit: string; minPeriod: string }> = {
	day: { unit: "days", minPeriod: "DD" }, month: { unit: "months", minPeriod: "MM" }, year: { unit: "years", minPeriod: "YYYY" } };
const DATE_FORMAT = { type: "date", intlOptions: {}, formatPerDateTimeUnit: { year: { year: "numeric" }, month: { month: "short" },
	day: { day: "numeric", month: "short" }, hour: { minute: "2-digit", hour: "2-digit", hour12: false },
	minute: { minute: "2-digit", hour: "2-digit", hour12: false }, second: { second: "2-digit", minute: "2-digit", hour: "2-digit", hour12: false } } };
const caption = (t: string) => `<p style="text-align:center;"><span style="font-size:16px;">${t.replace(/[<>&]/g, "")}</span></p>`;
const outName = (stat: string, field: string) => `${stat}_${field}`.toUpperCase();

export function fieldOf(info: any, name: string | undefined, what: string): string {
	const f = (info.fields ?? []).find((x: any) => x.name.toLowerCase() === String(name ?? "").toLowerCase());
	if (!f) {
		throw new ArcGISError(`${what}: no field '${name}'. Fields: ${(info.fields ?? []).map((x: any) => x.name).join(", ")}`,
			"bad_argument");
	}
	return f.name;
}

/** "#rrggbb" checked, or undefined. */
export function hexColor(color: string | undefined): string | undefined {
	if (color === undefined) return undefined;
	if (!/^#[0-9a-f]{6}$/i.test(color)) throw new ArcGISError(`color must be #rrggbb, not '${color}'.`, "bad_argument");
	return color.toLowerCase();
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function oidField(info: any): string {
	return info.objectIdField ?? (info.fields ?? []).find((f: any) => f.type === "esriFieldTypeOID")?.name ?? "OBJECTID";
}

/** Map widget, as in real dashboards; linkTo = the main map it moves with. */
export function mapWidget(webmapId: string, title: string, look: Look = CLASSIC, linkTo?: string, pointZoomScale = 1500) {
	const tools = linkTo ? [] : look.exec ? [{ type: "legendTool" }, { type: "mapContentsTool" }]
		: [{ type: "legendTool" }, { type: "searchTool" }, { type: "basemapGalleryTool" }];
	// pointZoomScale: how far the map zooms to a selected point. Dashboards' own default (10000) leaves a single point a
	// speck in the middle of the view; 1500 is close enough to see it
	return { ...widget("mapWidget", title), itemId: webmapId, linkedMapWidgetIds: linkTo ? [linkTo] : [], flashRepeats: 3, pointZoomScale,
		mapTools: tools, showMeasureTool: false, showNavigation: !look.exec, showPanRotate: false, showLocate: false, showCompass: false,
		showPopup: true, scalebarStyle: look.exec ? "none" : "line", editingEnabled: false, trackedFeatureRadius: 60,
		selectTool: { type: "selectTool", clickToSelect: false, advanceSketchTools: [] } };
}

const GOOD = "#36a852";
const BAD = "#d83020";

/** One statistic of field (count: of the object ids), as dashboards define it. */
function statistic(l: Layer, spec: Pick<WidgetSpec, "statistic" | "field">, what: string) {
	const stat = spec.statistic ?? "count";
	const field = stat === "count" && !spec.field ? oidField(l.info) : fieldOf(l.info, spec.field, what);
	return { stat, field, out: outName(stat, field),
		definition: [{ onStatisticField: field, statisticType: stat, outStatisticFieldName: outName(stat, field) }] };
}

/**
 * One number. With compare_to, the same statistic over those rows is the reference (a second dataset named
 * "reference", comparison "statistic"): the line under the value shows it and the change, green or red by
 * higher_is_better (defaultSettings at or above the reference, belowReferenceSettings under it).
 */
export function indicatorWidget(l: Layer, spec: WidgetSpec, look: Look = CLASSIC) {
	const { stat, field, definition } = statistic(l, spec, "indicator");
	const label = spec.title ?? (stat === "count" ? "Features" : `${stat} of ${field}`);
	const color = hexColor(spec.color) ?? (look.exec ? hex(EXEC_PALETTE[0]) : undefined);
	const icon = spec.icon ? { iconInfo: { align: "left", icon: iconSvg(spec.icon, color ?? "currentColor") } } : {};
	const value = { text: "{calculated/value}", weight: color ? "bold" : "normal", ...(color ? { fillColor: color } : {}) };
	const compare = spec.compare_to !== undefined;
	const main = dataset(l.source, { maxFeatures: undefined, outFields: [field], filter: widgetFilter(l.info, spec.filter),
		statisticDefinitions: definition });
	const reference = compare ? { ...main, name: "reference", filter: widgetFilter(l.info, spec.compare_to) } : null;
	const note = String(spec.compare_text ?? "vs {calculated/reference} ({calculated/percentChange})").replace(/[<>]/g, "");
	// green above and red below only when the caller said which way is better: a number like "the last 30 days" is not
	// good or bad, and colouring it read as a judgement
	const neutral = spec.higher_is_better === undefined;
	const settings = (below: boolean) => {
		const good = (spec.higher_is_better ?? true) !== below;
		const bottom = compare ? { maxHeight: 25, textInfo: { text: note, weight: "normal",
			...(neutral ? {} : { fillColor: good ? GOOD : BAD }) } } : null;
		return look.exec
			? { backgroundColor: look.panel ?? EXEC_PANEL, topSection: { maxHeight: 7, textInfo: { text: label, weight: "bold", fillColor: "#ffffff" } },
				middleSection: { maxHeight: 30, textInfo: value, ...icon },
				bottomSection: bottom ?? { maxHeight: 0, textInfo: { text: null, weight: "normal" } } }
			: compare
				? { topSection: { maxHeight: 7, textInfo: { text: label, weight: "normal" } }, middleSection: { maxHeight: 30, textInfo: value, ...icon },
					bottomSection: { ...bottom, maxHeight: 6 } }
				: { topSection: { maxHeight: 7, textInfo: { text: label, weight: "normal" } }, middleSection: { maxHeight: 30, textInfo: value, ...icon },
					bottomSection: { maxHeight: 6, textInfo: { text: null, weight: "normal" } } };
	};
	return { ...widget("indicatorWidget", label), datasets: reference ? [main, reference] : [main],
		defaultSettings: settings(false), ...(compare ? { belowReferenceSettings: settings(true) } : {}),
		verticalAlignment: "middle", comparison: compare ? "statistic" : "none", valueType: "statistic", noValueState: {}, showFeatureMenu: false,
		valueFormat: { ...NUMBER, prefix: false }, percentageFormat: { name: "percentage", prefix: false, style: "percent", useGrouping: true },
		ratioFormat: { name: "ratio", prefix: false, style: "decimal", useGrouping: true, maximumFractionDigits: 2 } };
}

const AXIS_TEXT = (weight = "normal") => ({ type: "chartText", visible: true, content: text(0, weight) });

/** A progress gauge from min to max, shaped like the gauge of a real 5.x dashboard (static min / max datasets). */
export function gaugeWidget(l: Layer, spec: WidgetSpec, max: number, look: Look = CLASSIC) {
	const { stat, field, out, definition } = statistic(l, spec, "gauge");
	const min = spec.min ?? 0;
	if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
		throw new ArcGISError(`gauge: max (${max}) must be above min (${min}).`, "bad_argument");
	}
	const label = spec.title ?? (stat === "count" ? "Features" : `${stat} of ${field}`);
	const color = rgb(hexColor(spec.color) ?? hex(look.exec ? EXEC_PALETTE[1] : PALETTE[0]));
	const solid = (c: number[]) => ({ type: "esriSFS", style: "esriSFSSolid", color: [...c, 255] });
	return { ...widget("gaugeWidget", label), ...(spec.title ? { title: spec.title } : {}),
		datasets: [{ type: "staticDataset", name: "min", data: min }, { type: "staticDataset", name: "max", data: max },
			dataset(l.source, { maxFeatures: undefined, outFields: [field], filter: widgetFilter(l.info, spec.filter), statisticDefinitions: definition })],
		chartConfig: { version: "25.0.0", type: "chart", orderOptions: {}, subType: "statisticGauge", innerRadius: 75, startAngle: -180, endAngle: 0,
			axes: [{ type: "chartAxis", visible: true, title: AXIS_TEXT("bold"),
				valueFormat: { type: "number", intlOptions: { style: "decimal", notation: "standard", minimumFractionDigits: 0, maximumFractionDigits: 1 } },
				lineSymbol: { type: "esriSLS", style: "esriSLSSolid", width: 0 }, labels: AXIS_TEXT(),
				guides: [{ type: "chartGuide", tooltipReverseColor: true, above: false, start: "0%", end: "100%",
					style: solid(look.exec ? [60, 65, 75] : [224, 224, 224]), name: "background", visible: true },
				{ type: "chartGuide", tooltipReverseColor: true, above: false, start: "0%", style: solid(color), name: "value", visible: true }],
				innerLabel: { type: "chartText", visible: true, content: { ...text(), verticalAlignment: "middle" } },
				needle: { type: "gaugeNeedle", visible: false, startWidth: 8, endWidth: 1, innerRadius: 0, symbol: { type: "esriSFS", style: "esriSFSSolid" } },
				ticks: { type: "gaugeAxisTick", visible: false }, onlyShowFirstAndLastLabels: true }],
			series: [{ type: "gaugeSeries", id: "main", name: "main", x: out, dataLabels: AXIS_TEXT(), dataTooltipVisible: true,
				dataTooltipReverseColor: true }] },
		valueType: "statistic", style: "progress", displayAsPercentage: false, valueFormat: { ...NUMBER, prefix: false },
		noValueState: {}, colorThresholds: [] };
}

function grouped(l: Layer, spec: WidgetSpec, kind: string) {
	const category = fieldOf(l.info, spec.field, `${kind} chart (field = the category)`);
	const stat = spec.statistic ?? (spec.value_field ? "sum" : "count");
	const value = stat === "count" ? (spec.value_field ? fieldOf(l.info, spec.value_field, kind) : category)
		: fieldOf(l.info, spec.value_field, `${kind} chart (value_field for ${stat})`);
	const y = outName(stat, value);
	const split = spec.split_by ? fieldOf(l.info, spec.split_by, `${kind} chart split_by`) : null;
	if (split === category) throw new ArcGISError(`${kind} chart: split_by must differ from field.`, "bad_argument");
	return { category, stat, value, y, split, ds: dataset(l.source, { groupByFields: split ? [category, split] : [category],
		orderByFields: [`${category} ASC`], outFields: split ? [category, split] : [category], filter: widgetFilter(l.info, spec.filter),
		statisticDefinitions: [{ onStatisticField: value, statisticType: stat, outStatisticFieldName: y }] }) };
}

/** Up to 12 category values with labels (coded-value domain names when there is a domain), most frequent first. */
export async function categories(ctx: Ctx, l: Layer, field: string): Promise<{ value: unknown; label: string }[]> {
	const res = await ctx.request(`${l.url}/query`, { where: "1=1", returnGeometry: false, groupByFieldsForStatistics: field,
		outStatistics: [{ statisticType: "count", onStatisticField: oidField(l.info), outStatisticFieldName: "n" }],
		orderByFields: "n DESC" });
	const coded = (l.info.fields ?? []).find((f: any) => f.name === field)?.domain?.codedValues ?? [];
	return (res.features ?? []).slice(0, 12).map((f: any) => {
		const value = f.attributes?.[field] ?? f.attributes?.[field.toLowerCase()] ?? null;
		return { value, label: String(coded.find((c: any) => c.code === value)?.name ?? value ?? "null") };
	});
}

/** Statistics over every row in one query (a gauge's default max, a number selector's range); out name -> value. */
export async function layerStats(ctx: Ctx, l: Layer, defs: { statisticType: string; onStatisticField: string; outStatisticFieldName: string }[]) {
	if (!defs.length) return {} as Record<string, number>;
	const res = await ctx.request(`${l.url}/query`, { where: "1=1", returnGeometry: false, outStatistics: defs });
	const row = res.features?.[0]?.attributes ?? {};
	const out: Record<string, number> = {};
	for (const d of defs) {
		const v = row[d.outStatisticFieldName] ?? row[d.outStatisticFieldName.toLowerCase()];
		if (typeof v === "number" && Number.isFinite(v)) out[d.outStatisticFieldName] = v;
	}
	return out;
}

export function pieWidget(l: Layer, spec: WidgetSpec, values: { value: unknown; label: string }[], look: Look = CLASSIC) {
	const g = grouped(l, spec, "pie");
	const palette = look.exec ? EXEC_PALETTE : PALETTE;
	// the map's own colors for these categories, and the widget's color when it names one
	const rendered = rendererColors(l, g.category);
	const mono = spec.color ? rgb(hexColor(spec.color)!) : null;
	return { ...widget("pieChartWidget", spec.title ?? `${g.value === g.category ? "Count" : `${g.stat} of ${g.value}`} by ${g.category}`),
		topCaption: caption(spec.title ?? `By ${g.category}`), datasets: [g.ds], actionMode: "monoSelection",
		categoryType: "groupByValues", dataLabelsFormat: "percentage", valueFormat: { ...NUMBER, prefix: false, useGrouping: false },
		percentageFormat: { name: "percentage", prefix: false, style: "percent", useGrouping: false, minimumFractionDigits: 1,
			maximumFractionDigits: 1 },
		chartConfig: { version: "25.1.0", type: "chart", orderOptions: {}, colorMatch: true,
			chartRenderer: { type: "uniqueValue", field1: g.category, uniqueValueInfos: values.map((v, i) => ({ label: v.label,
				symbol: fill(mono ?? rendered.get(String(v.value)) ?? palette[i % palette.length], [255, 255, 255], 0), value: v.value })) },
			series: [{ type: "pieSeries", id: "main", name: "main", x: g.category, y: g.y,
				dataLabels: { type: "chartText", visible: spec.labels ?? look.exec, content: text(0, "normal", look.exec ? undefined : 13) },
				dataTooltipVisible: true, dataTooltipReverseColor: true, optimizeDataLabelsOverlapping: true, alignDataLabels: true,
				innerRadius: look.exec ? 61 : 50, startAngle: look.exec ? 270 : 0,
				ticks: { type: "pieTick", lineSymbol: { type: "esriSLS", style: "esriSLSSolid", color: [214, 214, 214, 127.5] } },
				fillSymbol: fill([214, 214, 214], [255, 255, 255], 0), dataLabelsOffset: 10,
				// executive: slices under 10% join one grey "Other" slice
				sliceGrouping: look.exec
					? { sliceId: "__other-slice__", percentageThreshold: 10, fillSymbol: fill([214, 214, 214], [255, 255, 255], 0) }
					: { sliceId: "__other-slice__", percentageThreshold: 0, fillSymbol: fill([255, 255, 255], [255, 255, 255], 0), label: null } }],
			legend: { type: "chartLegend", visible: !look.exec, body: text(0, "normal", 13), position: "right", displayPercentage: true,
				displayNumericValue: false, labelMaxWidth: 100, valueLabelMaxWidth: 50 } } };
}

const axis = (category: boolean, guides: unknown[] = []) => ({ type: "chartAxis", visible: true,
	title: { type: "chartText", visible: true, content: text(category ? 0 : 270, "bold") },
	valueFormat: category ? { type: "category", characterLimit: 11 }
		: { type: "number", intlOptions: { style: "decimal", notation: "standard", minimumFractionDigits: 0, maximumFractionDigits: 1 } },
	lineSymbol: { type: "esriSLS", style: "esriSLSSolid", width: 1 }, labels: { type: "chartText", visible: true, content: text() },
	grid: { type: "esriSLS", style: "esriSLSSolid", width: 1 }, guides,
	...(category ? { scrollbar: { visible: true, width: 15, gripSize: 22 } } : { buffer: true }) });

const STACKED: Record<NonNullable<WidgetSpec["stacked"]>, string> = { side: "sideBySide", stacked: "stacked", percent: "stacked100" };

/** Target lines (value) and bands (value to "to") on the value axis, shaped like a real chart's guides. */
export function chartGuides(lines: WidgetSpec["lines"]) {
	return (lines ?? []).map((g, i) => {
		const start = Number(g.value);
		const end = g.to === undefined ? undefined : Number(g.to);
		if (!Number.isFinite(start) || (end !== undefined && !(Number.isFinite(end) && end > start))) {
			throw new ArcGISError(`lines[${i}]: value must be a number, and "to" a number above it.`, "bad_argument");
		}
		const c = rgb(hexColor(g.color) ?? "#d83020");
		const label = { type: "esriTS", angle: 0, color: [...c, 255], font: font("bold"), text: String(g.label ?? "").replace(/[<>]/g, ""),
			...(end === undefined ? { horizontalAlignment: "left" } : { verticalAlignment: "top" }) };
		return { type: "chartGuide", tooltipReverseColor: true, above: end === undefined, start, ...(end === undefined ? {} : { end }),
			style: end === undefined ? { type: "esriSLS", style: "esriSLSDash", color: [...c, 255], width: 2 }
				: { type: "esriSFS", style: "esriSFSSolid", color: [...c, 76.5] },
			label, name: String(g.label ?? ""), visible: true };
	});
}

/**
 * Bars or a line per category. split_by makes one series per value of a second field (the dashboard's splitBy: the
 * dataset groups by both fields, series are named by the split values read from the layer), side by side or stacked.
 */
export function serialWidget(l: Layer, spec: WidgetSpec, line: boolean, look: Look = CLASSIC, splits: { value: unknown; label: string }[] = [],
	chartVersion?: string, dashboardVersion?: string) {
	if (!chartVersion) {
		throw new ArcGISError(`This portal's Dashboards build (${dashboardVersion ?? "unknown"}) is not in the known-builds `
			+ "table, so the chart schema it accepts is unknown: writing 25.0.0 is what makes every chart say "
			+ "\"Can't access data\". Read the build's chartConfigVersions (portal_profile action=profile reports them) "
			+ `and add it to CHART_SCHEMA_BY_BUILD, or build the dashboard without charts. Known builds: `
			+ `${Object.entries(CHART_SCHEMA_BY_BUILD).map(([b, v]) => `${b} -> ${v}`).join(", ")}.`, "unknown_chart_schema");
	}
	const g = grouped(l, spec, line ? "line" : "bar");
	const palette = look.exec ? EXEC_PALETTE : PALETTE;
	const color = spec.color ? rgb(hexColor(spec.color)!) : look.exec ? EXEC_PALETTE[line ? 1 : 0] : PALETTE[0];
	// a category chart drawn on a layer with a uniqueValue renderer keeps the map's colors, value by value
	const rendered = spec.color ? new Map<string, number[]>() : rendererColors(l, g.category);
	const isDate = DATE_TYPES.has((l.info.fields ?? []).find((f: any) => f.name === g.category)?.type);
	if (spec.period && !isDate) throw new ArcGISError(`period needs a date field; '${g.category}' is not one.`, "bad_argument");
	// a split chart is a 5.x chart schema feature: an older Dashboards draws it as "No data" rather than as a chart
	const dashboardsMajor = Number(String(dashboardVersion ?? "").split(".")[0]);
	if (g.split && ((chartVersion && Number(String(chartVersion).split(".")[0]) < 25)
		|| (Number.isFinite(dashboardsMajor) && dashboardsMajor > 0 && dashboardsMajor < 5))) {
		throw new ArcGISError(`split_by needs a chart schema from Dashboards 5.x; this portal's Dashboards writes ${chartVersion}, `
			+ `which draws a split chart as "No data". Drop split_by, or make one chart per '${g.split}' value.`, "bad_argument");
	}
	if (g.split && !splits.length) throw new ArcGISError(`split_by '${g.split}' has no values in the layer.`, "bad_argument");
	if (spec.stacked && spec.stacked !== "side" && !g.split) throw new ArcGISError("stacked needs split_by (a series per value).", "bad_argument");
	const bin = isDate ? BINS[spec.period ?? "month"] : null;
	const labels = { type: "chartText", visible: spec.labels ?? false, content: text() };
	const one = (id: string, name: string, y: string, c: number[]) => {
		const series: Record<string, unknown> = { type: line ? "lineSeries" : "barSeries", id, name, x: g.category, y,
			dataLabels: labels, dataTooltipVisible: true, dataTooltipReverseColor: true,
			...(bin ? { binTemporalData: true, temporalBinning: { size: 1, unit: bin.unit, nullPolicy: "interpolate" } } : {}) };
		if (line) {
			Object.assign(series, { lineSmoothed: look.exec, lineSymbol: { type: "esriSLS", style: "esriSLSSolid", color: [...c, 255],
				width: look.exec ? 1 : 2 }, markerVisible: true, markerSymbol: { type: "esriSMS", style: "esriSMSCircle", color: [...c, 255],
				size: 8, outline: { type: "esriSLS", style: "esriSLSSolid", color: [...c, 255] } }, showArea: look.exec && !g.split,
				...(look.exec && !g.split ? { areaColor: [...c, 127.5] } : {}), connectLines: true });
		} else {
			series.fillSymbol = fill(c);
		}
		return series;
	};
	const series = g.split
		? splits.map((v, i) => one(String(v.value ?? "null"), v.label, String(v.value ?? "null"), palette[i % palette.length]))
		: [one(g.y, "groupByValues", g.y, color)];
	const chartRenderer = !g.split && rendered.size
		? { type: "uniqueValue", field1: g.category, uniqueValueInfos: [...rendered].map(([value, c]) => ({ value,
			label: String(value), symbol: fill(c, [255, 255, 255], 0) })) }
		: null;
	const template = g.split ? { splitBy: { fieldName: g.split, missingSeriesTemplate: { ...one("__split-by-template__",
		"__split-by-template__", "", [214, 214, 214]), y: undefined } } } : {};
	return { ...widget("serialChartWidget", spec.title ?? `${g.value === g.category ? "Count" : `${g.stat} of ${g.value}`} by ${g.category}`),
		topCaption: caption(spec.title ?? `By ${g.category}`), datasets: [g.ds], actionMode: "monoSelection", categoryType: "groupByValues",
		...template,
		valueFormat: NUMBER, labelFormat: { ...NUMBER, name: "label" }, category: { labelOverrides: [], nullLabel: "null", blankLabel: "blank" },
		parseDates: Boolean(bin), minPeriod: bin?.minPeriod ?? "MM", categoryAxisLabelsBehavior: "wrap",
		chartConfig: { version: "25.1.0", type: "chart", orderOptions: {}, colorMatch: Boolean(chartRenderer),
			...(chartRenderer ? { chartRenderer } : {}),
			axes: [bin ? { ...axis(true), valueFormat: DATE_FORMAT } : axis(true), axis(false, chartGuides(spec.lines))], series,
			legend: { type: "chartLegend", visible: Boolean(g.split), body: text(), position: g.split ? "right" : "bottom" },
			horizontalAxisLabelsBehavior: "wrap", verticalAxisLabelsBehavior: "hide", cursorCrosshair: { type: "cursorCrosshair",
				verticalLineVisible: false, horizontalLineVisible: false }, stackedType: STACKED[spec.stacked ?? "side"],
			...(spec.rotated ? { rotated: true } : {}) } };
}

/**
 * The colors a layer's own uniqueValue renderer gives each value of `field`: what the map shows is what the chart shows.
 * Empty when the layer is drawn another way (a single symbol, class breaks) or draws a different field.
 */
function rendererColors(l: Layer, field: string): Map<string, number[]> {
	const info = l.info;
	// the web map's own renderer first: that is what the user sees on the map, even when the service draws it another way
	const r = l.renderer ?? info?.drawingInfo?.renderer ?? info?.renderer;
	const out = new Map<string, number[]>();
	if (!r) return out;
	const on = String(r.field1 ?? r.field ?? "").toLowerCase();
	if (on && on !== field.toLowerCase()) return out;
	const infos = [...(r.uniqueValueInfos ?? []), ...(r.uniqueValueGroup?.classes ?? []).flatMap((c: any) => c.uniqueValueInfos ?? [])];
	for (const v of infos) {
		const c = v?.symbol?.color;
		if (Array.isArray(c) && c.length >= 3) out.set(String(v.value), c.slice(0, 3).map(Number));
	}
	return out;
}

function usefulFields(info: any, wanted?: string[]): string[] {
	if (wanted?.length) return wanted.map((f) => fieldOf(info, f, "fields"));
	return (info.fields ?? []).filter((f: any) => !SYSTEM.test(f.name) && f.type !== "esriFieldTypeGeometry").slice(0, 5).map((f: any) => f.name);
}

/** sort_by "FIELD" / "FIELD desc" -> orderByFields, or the fallback. */
function sortOrder(info: any, sortBy: string | undefined, fallback: string): string[] {
	if (!sortBy) return [fallback];
	const m = /^\s*(\S+)(?:\s+(asc|desc))?\s*$/i.exec(sortBy);
	if (!m) throw new ArcGISError(`sort_by must be "FIELD" or "FIELD desc", not '${sortBy}'.`, "bad_argument");
	return [`${fieldOf(info, m[1], "sort_by")} ${(m[2] ?? "asc").toUpperCase()}`];
}

/** The fields a highlight reads, checked, with its colours. */
function highlights(info: any, spec: WidgetSpec) {
	return (spec.highlight ?? []).map((h, i) => {
		const field = fieldOf(info, h.field, `highlight[${i}]`);
		const color = hexColor(h.color);
		const background = hexColor(h.background);
		if (!color && !background) throw new ArcGISError(`highlight[${i}]: give color and/or background (#rrggbb).`, "bad_argument");
		return { field, test: arcadeTest(info, field, h.when), color: color ?? "", background: background ?? "" };
	});
}

/**
 * A list whose rows take the colours of the first highlight they meet: the list's advanced formatting (an Arcade
 * expression on $datapoint returning textColor / backgroundColor).
 */
export function listFormatting(info: any, spec: WidgetSpec) {
	const hs = highlights(info, spec);
	if (!hs.length) return {};
	const lines = ["var textColor = '';", "var backgroundColor = '';",
		...hs.map((h, i) => `${i ? "} else if" : "if"} (${h.test}) {\n  textColor = '${h.color}';\n  backgroundColor = '${h.background}';`), "}",
		"return {\n  textColor: textColor,\n  backgroundColor: backgroundColor,\n  separatorColor: '',\n  selectionColor: '',\n"
			+ "  selectionTextColor: '',\n  attributes: {}\n};"];
	return { arcadeEnabled: true, expression: lines.join("\n") };
}

/**
 * A table whose highlighted cells take colours by condition, as the table's advanced formatting saves it: an Arcade
 * expression returning {cells: {FIELD: {displayText, textColor, backgroundColor, ...}}} for the coloured fields.
 */
export function tableFormatting(info: any, spec: WidgetSpec) {
	const hs = highlights(info, spec);
	if (!hs.length) return {};
	const byField = new Map<string, typeof hs>();
	for (const h of hs) byField.set(h.field, [...(byField.get(h.field) ?? []), h]);
	const pick = (list: typeof hs, key: "color" | "background") => list.filter((h) => h[key])
		.reduceRight((other, h) => `IIf(${h.test}, '${h[key]}', ${other})`, "''");
	const cells = [...byField].map(([field, list]) => {
		const f = (info.fields ?? []).find((x: any) => x.name === field);
		const shown = f?.domain?.codedValues ? `DomainName($datapoint, '${field}')`
			: DATE_TYPES.has(f?.type) ? `Text($datapoint[${JSON.stringify(field)}], 'D MMM Y')` : `$datapoint[${JSON.stringify(field)}]`;
		return `    ${JSON.stringify(field)}: {\n      displayText: ${shown},\n      textColor: ${pick(list, "color")},\n`
			+ `      backgroundColor: ${pick(list, "background")},\n      textAlign: 'left',\n      iconName: '',\n      iconAlign: '',\n`
			+ `      iconColor: '',\n      iconOutlineColor: ''\n    }`;
	});
	return { arcadeEnabled: true, expression: `return {\n  cells: {\n${cells.join(",\n")}\n  }\n};` };
}

export function listWidget(l: Layer, spec: WidgetSpec, look: Look = CLASSIC) {
	const first = spec.field ? fieldOf(l.info, spec.field, "list") : (l.info.displayField || usefulFields(l.info)[0] || oidField(l.info));
	const more = (spec.fields ?? []).map((f) => fieldOf(l.info, f, "list"));
	const text = look.exec
		? `<div style="align-items:center;display:flex;justify-content:space-between;padding:6px 5px;"><div style="color:#FFFFFF;`
			+ `font-size:13px;font-weight:500;">{field/${first}}</div><div style="color:#A0AEC0;font-size:11px;">`
			+ `${more.map((f) => `{field/${f}}`).join(" · ")}</div></div>`
		: [`<p><strong>{field/${first}}</strong></p>`, ...more.map((f) => `<p>${f}: {field/${f}}</p>`)].join("");
	return { ...widget("listWidget", spec.title ?? "List"), ...(spec.title ? { topCaption: caption(spec.title) } : {}),
		datasets: [dataset(l.source, { maxFeatures: 50, orderByFields: sortOrder(l.info, spec.sort_by, `${first} ASC`),
			// the object id always goes out: a selection is turned into a filter on it, and without the field the
			// filter is empty - the map hides everything, the zoom does nothing, the details show nothing filtered
			outFields: [...new Set([oidField(l.info), first, ...more, ...highlights(l.info, spec).map((h) => h.field)])],
			filter: widgetFilter(l.info, spec.filter) })],
		...listFormatting(l.info, spec), selectionMode: "single", iconType: look.exec ? "none" : "symbol", showFilter: true, text };
}

const STAT_ARCADE: Record<string, string> = { count: "COUNT", sum: "SUM", avg: "AVG", min: "MIN", max: "MAX" };

/**
 * A list with one row per value of group_by and its totals, like a hand-made "per governorate" list: an Arcade data
 * expression (GroupBy over FeatureSetByPortalItem, biggest first) and a list showing it. Returns the list widget and
 * the arcadeDataSourceItems entry it reads.
 */
export function groupedListWidget(l: Layer, spec: WidgetSpec, home: string, look: Look = CLASSIC) {
	if (!l.item) throw new ArcGISError("A grouped list needs the layer's item (target, or a map layer added from an item).", "bad_argument");
	const group = fieldOf(l.info, spec.group_by, "list group_by");
	const values = spec.values?.length ? spec.values : [{ label: "Count" }];
	if (values.length > 4) throw new ArcGISError("A grouped list shows up to 4 values per row.", "bad_argument");
	const stats = values.map((v, i) => {
		const statistic = v.statistic ?? (v.field ? "sum" : "count");
		const field = v.field ? fieldOf(l.info, v.field, `list value '${v.label}'`) : null;
		if (statistic !== "count" && !field) throw new ArcGISError(`list value '${v.label}': ${statistic} needs a field.`, "bad_argument");
		return { name: `value_${i + 1}`, label: String(v.label ?? `Value ${i + 1}`), field, statistic,
			color: hexColor(v.color) ?? hex(EXEC_PALETTE[i % EXEC_PALETTE.length]) };
	});
	const filtered = Object.keys(spec.filter ?? {}).map((name) => fieldOf(l.info, name, "filter"));
	// every field the expression touches is read: the group, the values, and the filter's fields
	const read = [...new Set([group, ...stats.map((s) => s.field).filter((f): f is string => Boolean(f)), ...filtered])];
	const filter = filterSql(l.info, spec.filter);
	const script = [
		`var fs = FeatureSetByPortalItem(Portal(${JSON.stringify(home)}), ${JSON.stringify(l.item.id)}, ${l.item.layer}, ${JSON.stringify(read)}, false);`,
		...(filter ? [`fs = Filter(fs, ${JSON.stringify(filter)});`] : []),
		`var rows = GroupBy(fs, [${JSON.stringify(group)}], [${stats.map((s) => `{ name: '${s.name}', expression: ${JSON.stringify(s.field ?? "1")}, `
			+ `statistic: '${STAT_ARCADE[s.statistic]}' }`).join(", ")}]);`,
		`return OrderBy(rows, '${stats[0].name} DESC');`,
	].join("\n");
	const title = spec.title ?? `By ${group}`;
	const arcade = { type: "arcadeItem", itemId: uuid(), name: title, script, refreshInterval: 0 };
	const name = look.exec ? "color:#FFFFFF;font-size:13px;font-weight:500;" : "font-size:13px;font-weight:500;";
	const text = `<div style="align-items:center;display:flex;justify-content:space-between;padding:6px 5px;"><div style="${name}">`
		+ `{field/${group}}</div><div style="align-items:center;display:flex;gap:15px;">${stats.map((s) => `<div><span style="color:`
		+ `${s.color};font-size:14px;"><strong>{field/${s.name}}</strong></span> <span style="color:#A0AEC0;font-size:10px;"><span `
		+ `style="margin-left:2px;">${esc(s.label)}</span></span></div>`).join("")}</div></div>`;
	const list = { ...widget("listWidget", title), ...(spec.title ? { topCaption: caption(spec.title) } : {}),
		datasets: [{ type: "serviceDataset", name: "main", dataSource: { type: "arcadeDataSource", itemId: arcade.itemId }, groupByFields: [],
			orderByFields: [], statisticDefinitions: [], maxFeatures: 50, outFields: [group, ...stats.map((s) => s.name)],
			returnDistinctValues: false, allowSourceDownload: false, allowSummaryDownload: false }],
		selectionMode: "single", iconType: "none", showFilter: false, text };
	return { list, arcade, group };
}

export function tableWidget(l: Layer, spec: WidgetSpec) {
	const fields = usefulFields(l.info, spec.fields);
	const alias = (n: string) => (l.info.fields ?? []).find((f: any) => f.name === n)?.alias ?? n;
	return { ...widget("tableWidget", spec.title ?? "Table"),
		datasets: [dataset(l.source, { outFields: [...new Set([...fields, ...highlights(l.info, spec).map((h) => h.field)])],
			filter: widgetFilter(l.info, spec.filter), ...(spec.sort_by ? { orderByFields: sortOrder(l.info, spec.sort_by, "") } : {}) })],
		...tableFormatting(l.info, spec), dataSettings: { type: "features", valueFields: fields },
		tableSettings: { layout: "fit-columns", scale: "medium", hoverText: false, rowStriping: true, selectionMode: "single",
			verticalGrid: { thickness: 1 }, horizontalGrid: { thickness: 1 },
			headerSettings: { textColor: "#ffffff", backgroundColor: "#004da8", rule: { thickness: 3 } } },
		columnSettings: fields.map((f) => ({ title: alias(f), fieldName: f, textAlign: "left", isBold: false, isItalic: false,
			isUnderlined: false })) };
}

export function detailsWidget(l: Layer, mapWidgetId: string | null, spec: WidgetSpec) {
	return { ...widget("detailsWidget", spec.title ?? "Details"), title: spec.title ?? "Details",
		noFilterState: { text: "Select a feature to see its details" },
		datasets: [dataset(l.source, { maxFeatures: 50, outFields: [], filter: widgetFilter(l.info, spec.filter) })],
		showTitle: true, showContents: true, showMedia: true, showAttachments: true, showFeatureMenu: true,
		...(mapWidgetId ? { mapWidgetId } : {}) };
}

export const legendWidget = (mapWidgetId: string) => ({ ...widget("legendWidget", "Legend"), mapWidgetId });
export const textWidget = (html: string) => ({ ...widget("richTextWidget", "Text"), datasets: [], text: html });

/** A web page inside the dashboard, as the Embedded content widget saves it. */
export function embedWidget(spec: WidgetSpec) {
	const url = String(spec.url ?? "").trim();
	if (!/^https:\/\/\S+$/i.test(url)) {
		throw new ArcGISError("An embed widget needs url: an https page (an Experience Builder app, a video...).", "bad_argument");
	}
	const image = /\.(png|jpe?g|gif|svg|webp)(\?\S*)?$/i.test(url);
	return { ...widget("embeddedContentWidget", spec.title ?? "Embedded content"), datasets: [], url, contentType: image ? "image" : "document",
		imageRefreshInterval: 0, videoSettings: { controls: true, autoplay: false, loop: false, muted: false, controlsList: "nodownload" },
		showFeatureMenu: false };
}

type Column = (typeof COLUMNS)[number];
/** A widget id, or a tabbed panel of several. */
export type LayoutEntry = string | { tabs: { id: string; tab: string }[] };
const COLUMN_OF: Partial<Record<WidgetSpec["type"], Column>> = { map: "center", table: "center", embed: "center", indicator: "left", gauge: "left",
	list: "left", legend: "left", text: "left", pie: "right", bar: "right", line: "right", details: "right" };

/** Puts a widget in its column; widgets of one column with a tab share that column's tabbed panel. */
export function placeWidget(columns: Record<Column, LayoutEntry[]>, id: string, spec: Pick<WidgetSpec, "type" | "column" | "tab">) {
	// a dashboard has three columns: "bottom" widgets go under the center ones
	const want = spec.column === "bottom" ? "center" : spec.column ?? COLUMN_OF[spec.type] ?? "left";
	const col = columns[want];
	const tab = spec.tab?.trim();
	if (!tab) {
		col.push(id);
		return;
	}
	const panel = col.find((e): e is Exclude<LayoutEntry, string> => typeof e !== "string");
	if (panel) panel.tabs.push({ id, tab });
	else col.push({ tabs: [{ id, tab }] });
}

const SOURCE_TYPES = new Set(["pieChartWidget", "serialChartWidget", "listWidget", "tableWidget"]);
const DATA_TYPES = new Set([...SOURCE_TYPES, "indicatorWidget", "gaugeWidget", "detailsWidget"]);
type Target = { targetId: string; by: "whereClause" | "geometry"; requiresSelection: boolean; fieldMap?: { sourceName: string; targetName: string }[] };
/** A target; field maps source (default the same field) to field. */
const to = (targetId: string, by: Target["by"], field?: string, source = field, requiresSelection = false): Target =>
	({ targetId, by, requiresSelection,
		...(field ? { fieldMap: [{ sourceName: source!, targetName: field }] } : {}) });
/** A data widget's datasets as targets: main, and reference when an indicator compares (so both see the same filter). */
const datasetsOf = (w: any, by: Target["by"], field?: string, source?: string, requiresSelection?: boolean) => (w.datasets ?? [])
	.filter((d: any) => d.type === "serviceDataset" && (d.name === "main" || d.name === "reference"))
	// A details widget takes the selection from either source as it comes: two targets that both waited left it on
	// "Select a feature" whichever one was used. Its own noFilterState is what shows until something is selected.
	.map((d: any) => to(`${w.id}#${d.name}`, by, field, source, requiresSelection ?? w.type === "detailsWidget"));

/** What wiring needs to know about a widget: its layer, the field a chart groups by, or the field a grouped (Arcade) list rows are. */
export type WidgetMeta = Map<string, { category?: string; groupedBy?: string; layer?: Layer }>;
/** The main map widget and the map layer showing each data layer (by layer key). */
export type MapWiring = { widget: any; layers: { layer: Layer; id: string }[] };
/** Fields that mean the same thing in two layers under different names. */
export type Links = { from: string; to: string }[];

/**
 * The name `field` of layer `from` has in layer `to`: itself on the same layer, else one paired with it in links (any
 * case), else a field of exactly the same name; null when `to` has none. Names differing only in case are not taken
 * for the same field (a parks layer's AREA is not a district layer's Area): links pair them when they are.
 */
export function correspondingField(from: Layer | undefined, field: string, to: Layer | undefined, links: Links = []): string | null {
	if (!from || !to) return null;
	if (keyOf(from) === keyOf(to)) return field;
	const fields: string[] = (to.info.fields ?? []).map((f: any) => String(f.name));
	const has = (name: string) => fields.find((f) => f.toLowerCase() === name.toLowerCase()) ?? null;
	const lower = field.toLowerCase();
	for (const l of links) {
		if (l.from.toLowerCase() === lower && has(l.to)) return has(l.to);
		if (l.to.toLowerCase() === lower && has(l.from)) return has(l.from);
	}
	return fields.includes(field) ? field : null;
}

/**
 * Wires the widgets like the dashboard's Actions tab: a selection in a chart, list or table filters every other data
 * widget of its layer and the map's copy of it (by where clause) and zooms the map to it; a chart also filters widgets
 * of other layers that share its field. A selection on the map, and moving the map (extent_filter), filter the data
 * widgets by geometry: the map's selection those of the same layer, or of every layer when it is a polygon. Grouped
 * (Arcade) lists have no geometry: they filter and are filtered by where clause through their field (fieldMap).
 * Returns what was wired.
 */
export function wireActions(widgets: any[], map: MapWiring | null, extentFilter: boolean, meta: WidgetMeta = new Map(), links: Links = []) {
	const groupedBy = (w: any) => meta.get(w.id)?.groupedBy;
	const layerOf = (w: any) => meta.get(w.id)?.layer;
	const same = (a: any, b: Layer | undefined) => Boolean(layerOf(a) && b && keyOf(layerOf(a)!) === keyOf(b));
	const data = widgets.filter((w) => DATA_TYPES.has(w.type) && !groupedBy(w));
	// a chart's dataset is a statistic (groupBy): it has no geometry, so a zoom/flash by geometry breaks the chart
	const zoomsMap = (w: any) => w.type === "listWidget" || w.type === "tableWidget";
	const isTotal = (w: any) => w.type === "indicatorWidget" || w.type === "gaugeWidget";
	const lists = widgets.filter((w) => groupedBy(w));
	const mapLayers = map?.layers ?? [];
	/** Grouped lists reached by `field` of layer `from`: those grouped by its counterpart in their layer. */
	const listsOn = (from: Layer | undefined, field: string | undefined, not?: any) => (field ? lists : [])
		.filter((g) => g !== not && same(g, from)).flatMap((g) => (groupedBy(g) === field
			? [to(`${g.id}#main`, "whereClause", field, field)] : []));
	for (const w of data.filter((o) => SOURCE_TYPES.has(o.type))) {
		const l = layerOf(w);
		const category = meta.get(w.id)?.category;
		// a chart or list filters the widgets of its own layer: reaching another layer by a field of the same name is a
		// cross-layer link (a pie on records hiding a cameras layer by record_type), and only selectors make those
		// a single row picked from a list is not a filter for the totals: only selectors and charts move a KPI
		const targets = [...data.filter((o) => o !== w && same(o, l) && !(zoomsMap(w) && isTotal(o)))
			.flatMap((o) => datasetsOf(o, "whereClause")), ...listsOn(l, category)];
		const actions: any[] = targets.length ? [{ type: "filter", targets }] : [];
		// the map is zoomed and flashed to the selection, not filtered down to it: filtering hid every other feature
		if (zoomsMap(w) && map && mapLayers.some((m) => l && keyOf(m.layer) === keyOf(l))) {
			const geometry = [to(map.widget.id, "geometry")];
			actions.push({ type: "zoom", targets: geometry }, { type: "flash", targets: geometry });
		}
		if (actions.length) w.events = [{ type: "selectionChanged", actions }];
	}
	for (const g of lists) {
		const field = groupedBy(g)!;
		const lg = layerOf(g);
		const targets = [...data.filter((o) => same(o, lg) || !layerOf(o)).flatMap((o) => datasetsOf(o, "whereClause", field, field)),
			...listsOn(lg, field, g),
			...mapLayers.filter((m) => lg && keyOf(m.layer) === keyOf(lg)).flatMap((m) =>
				[to(`${map!.widget.id}#${m.id}`, "whereClause", field, field)])];
		if (targets.length) g.events = [{ type: "selectionChanged", actions: [{ type: "filter", targets }] }];
	}
	// a details widget is driven by the widgets of its layer, not by the map too: one source
	const detailsLayers = new Set(data.filter((o) => o.type !== "detailsWidget" && layerOf(o)).map((o) => keyOf(layerOf(o)!)));
	const drivenByMap = (o: any) => !(o.type === "detailsWidget" && layerOf(o) && detailsLayers.has(keyOf(layerOf(o)!)));
	const extent = Boolean(map && extentFilter && data.length);
	if (extent) map!.widget.events = [{ type: "extentChanged", actions: [{ type: "filter",
		targets: data.filter(drivenByMap).flatMap((o) => datasetsOf(o, "geometry")) }] }];
	const selectable = mapLayers.map((m) => {
		const polygon = m.layer.info.geometryType === "esriGeometryPolygon";
		const targets = [...data.filter((o) => (polygon || same(o, m.layer) || !layerOf(o)) && drivenByMap(o))
			.flatMap((o) => datasetsOf(o, "geometry")),
			...lists.flatMap((g) => {
				const sf = correspondingField(layerOf(g), groupedBy(g)!, m.layer, links);
				return sf ? [to(`${g.id}#main`, "whereClause", groupedBy(g), sf)] : [];
			})];
		return { m, targets };
	}).filter((x) => x.targets.length);
	if (selectable.length) {
		map!.widget.layers = selectable.map(({ m, targets }) => ({ type: "layer",
			dataSource: { type: "layerDataSource", itemId: map!.widget.itemId, layerId: m.id },
			events: [{ type: "selectionChanged", actions: [{ type: "filter", targets }] }] }));
		map!.widget.selectTool = { ...map!.widget.selectTool, clickToSelect: true };
	}
	return { selecting_filters_others: [...data.filter((o) => SOURCE_TYPES.has(o.type)), ...lists].map((w) => w.name),
		map_extent_filters: extent, map_selection_filters: selectable.length > 0, zoom_to_selection: Boolean(map) };
}

const selector = (type: string, name: string) => ({ id: uuid(), dashboardItemType: "selector", name, noDataState: {}, noFilterState: {},
	focusModeEnabled: false, type });
const DATE_PRESETS: NonNullable<SelectorSpec["presets"]> = [{ label: "24 hours", last: 24, unit: "hour" },
	{ label: "7 days", last: 7, unit: "day" }, { label: "30 days", last: 30, unit: "day" }, { label: "12 months", last: 12, unit: "month" }];
const presetFilter = (rule: Record<string, unknown>) => ({ type: "filterGroup", condition: "OR", rules: [{ type: "filterGroup", condition: "AND",
	rules: [{ type: "filterRule", field: { name: "filterField", type: "esriFieldTypeDate" }, ...rule }] }] });

/** A selector's field, checked against what its kind can filter. */
function selectorField(info: any, s: SelectorSpec) {
	const name = fieldOf(info, s.field, `${s.type} selector`);
	const f = (info.fields ?? []).find((x: any) => x.name === name);
	const kind = f.type === "esriFieldTypeDate" ? "date" : NUMERIC_TYPES.has(f.type) ? "number" : f.type === "esriFieldTypeString" ? "category" : null;
	if (s.type === "date" ? kind !== "date" : s.type === "number" ? kind !== "number" : !(kind === "category" || kind === "number")) {
		throw new ArcGISError(`A ${s.type} selector cannot filter '${name}' (${f.type}).`, "bad_argument");
	}
	return { name, label: String(s.title ?? f.alias ?? name).replace(/[<>]/g, "") };
}

/**
 * The dashboard's selectors, shaped like real ones: a category selector lists the field's values from the layer
 * ("All" first; one value or several), a date selector offers "last N" presets as buttons (then All, the default) or a
 * calendar, a number selector a spinner over the field's range (range = the field's min / max, read by the caller).
 */
export function selectorWidget(l: Layer, s: SelectorSpec, range?: { min: number; max: number }) {
	const { name, label } = selectorField(l.info, s);
	if (s.type === "category") {
		if (s.display === "calendar") throw new ArcGISError("display=calendar is for date selectors.", "bad_argument");
		const buttons = s.display === "buttons";
		return { ...selector("categorySelectorWidget", label), label, placeholderText: "All", showActionButtons: Boolean(s.multiple),
			datasets: [dataset(l.source, { groupByFields: [name], orderByFields: [`${name} asc`], maxFeatures: 50, clientSideStatistics: false,
				statisticDefinitions: [{ onStatisticField: name, outStatisticFieldName: "count_result", statisticType: "count" }] })],
			category: { type: "groupByValues", nullLabel: "Null", blankLabel: "Blank", labelOverrides: [] },
			selection: { operator: s.multiple ? "is_in" : "equal", allowNone: true, noneLabel: "All", noneLabelPlacement: "first",
				type: s.multiple ? "multiple" : "single" },
			showFilter: !buttons, displayType: buttons ? "button_bar" : "list", maxSize: buttons ? "none" : "compact",
			presentationMode: buttons ? "inline" : "dropdown" };
	}
	if (s.type === "date") {
		if (s.display === "calendar") {
			return { ...selector("dateSelectorWidget", label), label, showActionButtons: true, datasets: [], optionType: "datePicker",
				datePickerOption: { type: "datePicker", displayType: "calendar", selectionType: "single", unit: "minute", operator: "is_on",
					minDefaultType: "none", maxDefaultType: "none", monthFormat: "numeric" }, presentationMode: "dropdown" };
		}
		const presets = s.presets?.length ? s.presets : DATE_PRESETS;
		const namedFilters = presets.map((p, i) => {
			const rule = filterRule({ fields: [{ name: "x", type: "esriFieldTypeDate" }] }, "x", { op: "last", value: p.last, unit: p.unit });
			if (!String(p.label ?? "").trim()) throw new ArcGISError(`date selector presets[${i}] needs a label.`, "bad_argument");
			return { displayName: String(p.label).replace(/[<>]/g, ""), filter: presetFilter({ operator: rule.operator, constraint: rule.constraint }) };
		});
		// "All" is the last preset and the default: every row with a date
		namedFilters.push({ displayName: "All", filter: presetFilter({ operator: "is_not_null", constraint: { type: "nil" } }) });
		return { ...selector("dateSelectorWidget", label), label, datasets: [], optionType: "definedOptions", presentationMode: "inline",
			definedOptions: { type: "definedOptions", defaultSelection: "last", noneLabelPlacement: "first", allowNone: false, namedFilters,
				displayType: "button_bar", maxSize: "none" } };
	}
	const min = s.min ?? range?.min ?? 0;
	const max = s.max ?? range?.max ?? 100;
	if (!(Number.isFinite(min) && Number.isFinite(max) && max > min)) throw new ArcGISError(`number selector: max must be above min.`, "bad_argument");
	const step = s.step ?? 1;
	if (!(step > 0)) throw new ArcGISError("number selector: step must be above 0.", "bad_argument");
	const decimals = Math.min(6, (String(step).split(".")[1] ?? "").length);
	const op = s.operator ?? ">=";
	return { ...selector("numericSelectorWidget", label), label, datasets: [], displayType: "spinner", selectionType: "single",
		operator: { ">=": "greater_or_equal", "<=": "less_or_equal", "=": "equal" }[op], requireValue: true,
		firstDefault: op === "<=" ? max : min, secondDefault: max, increment: step, precision: decimals,
		valueFormat: { name: "value", prefix: false, style: "decimal", useGrouping: true, minimumFractionDigits: 0, maximumFractionDigits: decimals,
			valuePrefix: "", valueSuffix: "" },
		constraint: { type: "fixed", lowerLimit: min, upperLimit: max }, presentationMode: "dropdown" };
}

/**
 * Selectors filter every data widget (main, and reference) and the map's copy of the layer: a category selector by its
 * field, date and number selectors through filterField (fieldMap), as real dashboards wire them. Widgets and map layers
 * of other layers are reached through the field they share with the selector's layer (same name or links). Grouped
 * (Arcade) lists are reached only by a category selector on their own field. Returns, per selector, what it does not
 * reach.
 */
export function wireSelectors(selectors: { widget: any; field: string; layer?: Layer }[], widgets: any[], map: MapWiring | null,
	meta: WidgetMeta = new Map(), links: Links = []) {
	const layerOf = (w: any) => meta.get(w.id)?.layer;
	const data = widgets.filter((w) => DATA_TYPES.has(w.type) && !meta.get(w.id)?.groupedBy);
	const lists = widgets.filter((w) => meta.get(w.id)?.groupedBy);
	return selectors.map(({ widget: s, field, layer }) => {
		const category = s.type === "categorySelectorWidget";
		const there = (l: Layer | undefined) => (l && layer ? correspondingField(layer, field, l, links) : field);
		const reached = data.filter((o) => there(layerOf(o)));
		const listsReached = lists.filter((g) => category && there(layerOf(g)) === meta.get(g.id)?.groupedBy);
		const targets = [...reached.flatMap((o) => {
			const tf = there(layerOf(o))!;
			const sameLayer = !layer || !layerOf(o) || keyOf(layer) === keyOf(layerOf(o)!);
			return category ? (sameLayer ? datasetsOf(o, "whereClause") : datasetsOf(o, "whereClause", tf, field))
				: datasetsOf(o, "whereClause", tf, "filterField");
		}), ...listsReached.map((g) => to(`${g.id}#main`, "whereClause", meta.get(g.id)!.groupedBy, field)),
		...(map?.layers ?? []).flatMap((m) => {
			const tf = there(m.layer);
			return tf ? [to(`${map!.widget.id}#${m.id}`, "whereClause", tf, category ? field : "filterField")] : [];
		})];
		if (targets.length) s.events = [{ type: "selectionChanged", actions: [{ type: "filter", targets }] }];
		const missed = [...data.filter((o) => !reached.includes(o)), ...lists.filter((g) => !listsReached.includes(g))].map((g) => g.name);
		return { selector: s.name, field, ...(missed.length ? { does_not_filter: missed } : {}) };
	});
}

/** Columns of widget ids / tabbed panels -> nested stack layout (columns side by side, entries stacked in each). */
export function layoutFor(columns: { ids: LayoutEntry[]; width: number; weights?: number[] }[]) {
	const cols = columns.filter((c) => c.ids.length);
	const total = cols.reduce((s, c) => s + c.width, 0) || 1;
	const entry = (e: LayoutEntry, height: number) => (typeof e === "string"
		? { width: 1, height, type: "itemLayoutElement", id: e }
		: { width: 1, height, id: uuid(), type: "tabsLayoutElement",
			elements: e.tabs.map((t) => ({ width: 1, height: 1, tabName: t.tab, type: "itemLayoutElement", id: t.id })) });
	return { type: "dockingLayout", rootElement: { width: 1, height: 1, id: uuid(), type: "stackLayoutElement", orientation: "col",
		elements: cols.map((c) => {
			// a column of numbers and a list does not split evenly: a number takes a strip, the list the rest of the
			// column (an even split left a list two rows tall under two indicators)
			const weights = c.ids.map((_, i) => c.weights?.[i] ?? 1);
			const sum = weights.reduce((s, w) => s + w, 0) || 1;
			return { width: c.width / total, height: 1, id: uuid(), type: "stackLayoutElement", orientation: "row",
				elements: c.ids.map((e, i) => entry(e, weights[i] / sum)) };
		}) } };
}

// --- the mobile view --------------------------------------------------------------------------------------------

/** A widget of the phone view: its id there, what it is, the name its tab gets, and whether it is the main map. */
export type MobileEntry = { id: string; type: WidgetSpec["type"]; name: string; main?: boolean };

const MOBILE_NUMBERS = new Set<WidgetSpec["type"]>(["indicator", "gauge"]);
const NUMBERS_PER_ROW = 2;
const NUMBER_ROWS = 2;
const NUMBER_ROW_HEIGHT = 0.13;

/**
 * A phone layout, as the mobile views of real dashboards are laid out: one column. Indicators and gauges go two to a
 * line at the top (the first four; a phone is too narrow and too short for more), the main map under them, and every
 * other widget in one tabbed panel at the bottom, a tab each. The heights add up to 1: the screen, without scrolling.
 */
export function mobileLayout(entries: MobileEntry[]) {
	const numbers = entries.filter((e) => MOBILE_NUMBERS.has(e.type)).slice(0, NUMBERS_PER_ROW * NUMBER_ROWS);
	const map = entries.find((e) => e.main);
	const rest = entries.filter((e) => e !== map && !numbers.includes(e));
	const item = (e: MobileEntry, width: number, height: number, tab = false) => ({ width, height, ...(tab ? { tabName: e.name } : {}),
		type: "itemLayoutElement", id: e.id });
	const rows: MobileEntry[][] = [];
	for (let i = 0; i < numbers.length; i += NUMBERS_PER_ROW) rows.push(numbers.slice(i, i + NUMBERS_PER_ROW));
	// the lines of numbers are thin; the map and the tabbed panel share what is left
	const parts: { thin: boolean; make: (height: number) => Record<string, unknown> }[] = rows.map((row) => ({ thin: true,
		make: (height) => (row.length === 1 ? item(row[0], 1, height) : { width: 1, height, id: uuid(), type: "stackLayoutElement",
			orientation: "col", elements: row.map((e) => item(e, 1 / row.length, 1)) }) }));
	if (map) parts.push({ thin: false, make: (height) => item(map, 1, height) });
	if (rest.length) {
		parts.push({ thin: false, make: (height) => (rest.length === 1 ? item(rest[0], 1, height)
			: { width: 1, height, id: uuid(), type: "tabsLayoutElement", elements: rest.map((e) => item(e, 1, 1, true)) }) });
	}
	const wide = parts.filter((p) => !p.thin).length;
	const thinHeight = wide ? NUMBER_ROW_HEIGHT : 1 / parts.length;
	const wideHeight = wide ? (1 - rows.length * NUMBER_ROW_HEIGHT) / wide : 0;
	let left = 1;
	const elements = parts.map((p, i) => {
		// rounded like the builder's own; the last takes what is left, so the column is exactly the screen
		const height = i === parts.length - 1 ? Math.round(left * 1000) / 1000 : Math.round((p.thin ? thinHeight : wideHeight) * 1000) / 1000;
		left -= height;
		return p.make(height);
	});
	return { type: "dockingLayout", rootElement: { width: 1, height: 1, id: uuid(), type: "stackLayoutElement", orientation: "row", elements } };
}

/**
 * Copies of dashboard elements under new ids. Every reference between them follows (a legend's mapWidgetId, a linked
 * map, an action's "<widget id>#main" target): the ids are UUIDs, so replacing the text replaces exactly the id.
 */
export function copyWithIds<T>(elements: T, ids: Map<string, string>): T {
	let text = JSON.stringify(elements);
	for (const [from, to] of ids) text = text.split(from).join(to);
	return JSON.parse(text);
}

/** Where a widget's data comes from: a feature layer item (target + layer), or a layer of the web map (layer). */
type LayerRef = { target?: string; layer?: string | number };

/** A feature layer of the web map by index, title or id (default the first). */
function mapOp(mapData: any, layer: string | number | undefined) {
	const ops = (mapData?.operationalLayers ?? []).filter((o: any) => o.url && /\/(FeatureServer|MapServer)\/\d+$/i.test(o.url));
	const ref = String(layer ?? "").toLowerCase();
	const op = layer === undefined ? ops[0]
		: typeof layer === "number" || /^\d+$/.test(ref) ? ops[Number(layer)]
			: ops.find((o: any) => [o.title, o.id].map((v) => String(v).toLowerCase()).includes(ref));
	if (!op) throw new ArcGISError(`No feature layer '${layer ?? 0}' in the map: ${ops.map((o: any) => o.title).join(", ") || "none"}`, "not_found");
	return op;
}

async function dataLayer(ctx: Ctx, args: LayerRef, map: any | null, mapData: any): Promise<Layer> {
	if (args.target) {
		const id = requireId(args.target);
		const url = await resolveLayerUrl(ctx, id, args.layer ?? 0);
		const layer = Number(url.split("/").pop());
		// the same layer drawn by the dashboard's web map: its colours are the ones on the map
		const op = (mapData?.operationalLayers ?? []).find((o: any) => o.url && sameUrl(o.url, url));
		return { url, source: { type: "layerDataSource", itemId: id, layerId: layer }, info: await ctx.request(url), mapId: null,
			renderer: op?.layerDefinition?.drawingInfo?.renderer ?? op?.drawingInfo?.renderer, item: { id, layer } };
	}
	if (!map) throw new ArcGISError("A dashboard needs data: target (a feature layer item id) and/or webmap_id.", "bad_argument");
	const op = mapOp(mapData, args.layer);
	return { url: op.url, source: { type: "layerDataSource", itemId: map.id, layerId: op.id }, info: await ctx.request(op.url), mapId: map.id,
		renderer: op.layerDefinition?.drawingInfo?.renderer ?? op.drawingInfo?.renderer,
		item: op.itemId ? { id: op.itemId, layer: Number(String(op.url).split("/").pop()) } : null };
}

/** Widgets chosen from the layer when none are asked for: a count, a chart by a category field, a table. */
export function autoWidgets(info: any, hasMap: boolean): WidgetSpec[] {
	const fields = (info.fields ?? []).filter((f: any) => !SYSTEM.test(f.name));
	const cat = fields.find((f: any) => f.type === "esriFieldTypeString" && f.domain?.codedValues)
		?? fields.find((f: any) => f.type === "esriFieldTypeString" && /type|status|categ|class|kind|zone|region/i.test(f.name))
		?? fields.find((f: any) => f.type === "esriFieldTypeString" && f.name !== info.displayField);
	const num = fields.find((f: any) => ["esriFieldTypeDouble", "esriFieldTypeInteger", "esriFieldTypeSingle"].includes(f.type));
	const date = fields.find((f: any) => DATE_TYPES.has(f.type));
	const out: WidgetSpec[] = [{ type: "indicator", statistic: "count", title: "Features" }];
	if (num) out.push({ type: "indicator", statistic: "sum", field: num.name });
	if (hasMap) out.push({ type: "map" }, { type: "legend" });
	if (cat) out.push({ type: "pie", field: cat.name });
	if (cat && num) out.push({ type: "bar", field: cat.name, value_field: num.name, statistic: "sum" });
	if (date) out.push({ type: "line", field: date.name, period: "month", title: `Over time (${date.alias || date.name})` });
	out.push({ type: "table" });
	return out;
}

const sameUrl = (a: unknown, b: unknown) => String(a ?? "").replace(/\/+$/, "").toLowerCase() === String(b ?? "").replace(/\/+$/, "").toLowerCase();

/** What to write when the portal does not say which Dashboards it runs. */
export const DASHBOARD_VERSION = "5.1.0";

/**
 * The Dashboards version the portal itself runs. ArcGIS Online and an Enterprise portal ship different builds, and a
 * dashboard item written for a newer one is refused by the older one ("This is a newer dashboard item version than
 * your app supports"). The app's page names its bundle (`assets/nickel-<build>.js`) and that bundle carries
 * `buildVersion`, so the item is written in the portal's own version instead of a fixed one.
 */
export async function portalDashboardsVersion(ctx: Ctx): Promise<{ version: string | null; source: string }> {
	const root = `${ctx.props.portal.replace(/\/+$/, "")}/apps/dashboards/`;
	const index = await readText(ctx, root);
	const asset = /assets\/nickel-[A-Za-z0-9._-]+\.js/i.exec(index)?.[0] ?? /nickel-[A-Za-z0-9._-]+\.js/i.exec(index)?.[0];
	if (asset) {
		const url = new URL(asset, root).href;
		const bundle = await readText(ctx, url);
		const m = /"?buildVersion"?\s*[:=]\s*"?(\d+\.\d+(?:\.\d+)?)"?/i.exec(bundle);
		if (m) return { version: m[1], source: url };
	}
	const m = /"?buildVersion"?\s*[:=]\s*"?(\d+\.\d+(?:\.\d+)?)"?/i.exec(index);
	if (m) return { version: m[1], source: root };
	return { version: null, source: `${root} names no buildVersion` };
}

/**
 * The chart schema a dashboard build carries. The 25.1 chart config is what ArcGIS Online's 5.x dashboards write; an
 * Enterprise build older than 5.0 (4.x, e.g. Enterprise 11.5) predates it and gets the 25.0 schema.
 */
export function chartConfigVersion(dashboardVersion: string | null): string | null {
	const version = String(dashboardVersion ?? DASHBOARD_VERSION);
	const major = Number(version.split(".")[0]);
	if (!Number.isFinite(major)) return null;
	if (major >= 5) return "25.1.0";
	// A 4.x build does NOT all share one chart schema: 4.32 writes 18.1.0, and 25.0.0 is a 5.x schema it cannot read
	// (every chart says "Can't access data"). Only builds whose schema is known are answered; anything else is null,
	// and a chart is refused rather than written with a version this build never uses.
	return CHART_SCHEMA_BY_BUILD[version.split(".").slice(0, 2).join(".")] ?? null;
}

/**
 * The chart schema each known Dashboards build writes. Fill a row from the build's own bundle
 * (`chartConfigVersions: [...]` in the Dashboards app) before building charts against it.
 */
export const CHART_SCHEMA_BY_BUILD: Record<string, string> = {
	"4.32": "18.1.0",
	"4.31": "18.0.0",
	"4.30": "17.2.1",
};

/** A page of the portal's own apps: JSON when it answers JSON, the text of the page when it answers HTML. */
async function readText(ctx: Ctx, url: string): Promise<string> {
	try {
		const body = await (ctx.publicGet ?? ctx.request)(url);
		return typeof body === "string" ? body : JSON.stringify(body);
	} catch (e) {
		if (e instanceof ArcGISError && typeof e.body === "string") return e.body; // an HTML page: not JSON
		return "";
	}
}

/** The keys each options bag accepts; anything else is reported back instead of being dropped on the floor. */
const ALLOWED_KEYS = {
	options: ["header", "title", "subtitle", "logo_url", "logo_link", "logo_size", "menu_links", "sidebar_title",
		"header_background", "header_color", "caption", "theme", "colors", "welcome", "layout", "widgets", "map", "map_item_id",
		"folder", "tags", "summary", "phone", "selectors", "arrangement", "corners", "spacing", "font", "background", "text_color"],
	colors: ["mode", "brand", "background", "panel", "text", "header", "header_text", "corners", "spacing", "font"],
	welcome: ["title", "subtitle", "text", "button", "once"],
	layout: ["widget", "rows", "columns", "tabs", "size", "tab"],
} as const;

/** Keys in `obj` that are not in `allowed`. */
export function unknownKeys(obj: unknown, allowed: readonly string[]): string[] {
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];
	return Object.keys(obj as Record<string, unknown>).filter((k) => !allowed.includes(k));
}

/** Every key a layout tree carries that the layout grammar does not know, with its path. */
export function unknownLayoutKeys(spec: unknown, path = "layout"): string[] {
	if (!spec || typeof spec !== "object" || Array.isArray(spec)) return [];
	const out: string[] = [];
	for (const key of Object.keys(spec as Record<string, unknown>)) {
		if (!(ALLOWED_KEYS.layout as readonly string[]).includes(key)) out.push(`${path}.${key}`);
	}
	const o = spec as Record<string, unknown>;
	for (const kind of ["rows", "columns", "tabs"]) {
		const list = o[kind];
		if (Array.isArray(list)) list.forEach((child, i) => out.push(...unknownLayoutKeys(child, `${path}.${kind}[${i}]`)));
	}
	return out;
}

export async function createDashboard(ctx: Ctx, args: AppArgs) {
	const map = args.webmap_id ? await ctx.request(`${base(ctx)}/content/items/${requireId(args.webmap_id)}`) : null;
	if (map && map.type !== "Web Map") throw new ArcGISError(`webmap_id must be a Web Map; ${map.id} is a ${map.type}.`, "bad_argument");
	const mapData = map ? await ctx.request(`${base(ctx)}/content/items/${map.id}/data`) : null;
	const l = await dataLayer(ctx, args, map, mapData);
	const links: Links = args.links ?? [];
	// each widget or selector may read its own layer: another item (target + layer), another layer of the web map
	// (layer), or another layer of the dashboard's item (layer); each is read once
	const cache = new Map<string, Promise<Layer>>();
	const layerFor = (ref: LayerRef): Promise<Layer> => {
		if (ref.target === undefined && ref.layer === undefined) return Promise.resolve(l);
		const r: LayerRef = ref.target !== undefined ? { target: ref.target, layer: ref.layer }
			: map ? { layer: ref.layer } : { target: args.target, layer: ref.layer };
		// the same layer named two ways is read once
		const key = r.target === undefined ? `map:${mapOp(mapData, r.layer).id}` : `${r.target}|${String(r.layer ?? 0).toLowerCase()}`;
		if (!cache.has(key)) cache.set(key, dataLayer(ctx, r, map, mapData));
		return cache.get(key)!;
	};
	const specs = args.widgets?.length ? args.widgets : autoWidgets(l.info, Boolean(map));
	// read once, before anything is built: a chart's schema decides whether it can carry a split at all
	const profile = await portalProfile(ctx);
	// a panel colour of your own: the executive style's dark panels take it instead of the built-in one
	const look: Look = { exec: args.style === "executive",
		...(args.colors?.panel ? { panel: color(String(args.colors.panel), "colors.panel") } : {}) };
	// "Midnight Blue" and "midnight_blue" are the theme midnight-blue. A name that is no theme does not stop the dashboard:
	// it is made in the light theme, and the answer says so (it used to become light without a word).
	const askedTheme = String(args.theme ?? (look.exec ? "navy" : "light")).trim().toLowerCase().replace(/[\s_]+/g, "-");
	const knownTheme = askedTheme === "navy" || (DEFINED_THEMES as readonly string[]).includes(askedTheme);
	const themeName = knownTheme ? askedTheme : "light";
	const themeNote = knownTheme || args.colors ? null
		: `theme '${args.theme}' is not a dashboard theme, so light was used. Themes: ${[...DEFINED_THEMES, "navy"].join(", ")}; colors makes one of your own.`;
	// a custom theme is a resource of the dashboard: the navy one of the executive look, or one made from colors
	const customScheme = args.colors ? customTheme(args.colors) : themeName === "navy" ? NAVY_THEME : null;
	const theme = args.colors ? "custom" : themeName;
	const headerColors = { background: args.colors?.header ?? args.header_color, text: args.colors?.header_text };
	const headerLook = { ...(headerColors.background ? { backgroundColor: color(headerColors.background, "the header colour") } : {}),
		...(headerColors.text ? { textColor: color(headerColors.text, "colors.header_text"), titleTextColor: color(headerColors.text, "colors.header_text") } : {}) };
	// header may arrive as an argument or inside the options bag (which is merged into the arguments)
	const showHeader = (args.header ?? args.options?.header) !== false;
	const welcome = args.welcome ? splashScreen(args.welcome, args.logo_url?.trim()) : null;
	const logo = args.logo_url?.trim();
	if (logo && !/^https:\/\/\S+$/i.test(logo)) throw new ArcGISError("logo_url must be an https link to an image.", "bad_argument");
	const https = (u: string | undefined, what: string) => {
		const v = String(u ?? "").trim();
		if (!/^https:\/\/\S+$/i.test(v)) throw new ArcGISError(`${what} must be an https link.`, "bad_argument");
		return v;
	};
	const logoLink = args.logo_link === undefined ? undefined : https(args.logo_link, "logo_link");
	const menu = (args.menu_links ?? []).map((m, i) => ({ key: String(m.label ?? "").replace(/[<>]/g, "").trim() || `Link ${i + 1}`,
		link: https(m.url, `menu_links[${i}].url`) }));
	const selectorSpecs = args.selectors ?? [];
	const widgetLayers: Layer[] = [];
	for (const sp of specs) widgetLayers.push(await layerFor(sp));
	const selectorLayers: Layer[] = [];
	for (const sp of selectorSpecs) selectorLayers.push(await layerFor(sp));
	// the statistics read once per layer, before anything is made: gauges' default max, number selectors' ranges
	const statDefs = [
		...specs.flatMap((sp, i) => (sp.type === "gauge" && sp.max === undefined
			? [{ layer: widgetLayers[i], def: { ...statistic(widgetLayers[i], sp, "gauge").definition[0], outStatisticFieldName: `GAUGE_${i}` } }] : [])),
		...selectorSpecs.flatMap((sp, i) => (sp.type === "number" && (sp.min === undefined || sp.max === undefined)
			? (["min", "max"] as const).map((k) => ({ layer: selectorLayers[i], def: { statisticType: k,
				onStatisticField: fieldOf(selectorLayers[i].info, sp.field, "number selector"), outStatisticFieldName: `${k.toUpperCase()}_${i}` } }))
			: [])),
	];
	const stats: Record<string, number> = {};
	for (const layer of [...new Set(statDefs.map((d) => d.layer))]) {
		Object.assign(stats, await layerStats(ctx, layer, statDefs.filter((d) => d.layer === layer).map((d) => d.def)));
	}
	const title = args.title ?? `${l.info.name ?? "Layer"} dashboard`;
	const self = await portalSelf(ctx);
	const columns: Record<Column, LayoutEntry[]> = { left: [], center: [], right: [], bottom: [] };
	const exbOnly = specs.find((sp) => EXB_ONLY.has(sp.type));
	if (exbOnly) throw new ArcGISError(`'${exbOnly.type}' widgets are for Experience Builder apps (kind=experience); dashboards use selectors.`, "bad_argument");
	const widgets: any[] = [];
	const arcade: any[] = [];
	const meta: WidgetMeta = new Map();
	// the main map is webmap_id; more map widgets (each with its own webmap_id) move with it
	const mapSpecs = specs.filter((s) => s.type === "map");
	const mainSpec = mapSpecs.find((s) => !s.webmap_id || s.webmap_id === args.webmap_id);
	if (mapSpecs.length && !map) throw new ArcGISError("A map widget needs webmap_id (the dashboard's main map).", "bad_argument");
	if (mapSpecs.length && !mainSpec) throw new ArcGISError("One map widget must show the dashboard's webmap_id.", "bad_argument");
	const mapW: any = mainSpec && map
		? mapWidget(map.id, mainSpec.title ?? map.title, look, undefined, mainSpec.point_zoom_scale) : null;
	for (const [i, s] of specs.entries()) {
		const l = widgetLayers[i];
		let w: any;
		if (s.type === "map") {
			if (s === mainSpec) w = mapW;
			else {
				const other = await ctx.request(`${base(ctx)}/content/items/${requireId(s.webmap_id!)}`);
				if (other.type !== "Web Map") throw new ArcGISError(`map webmap_id must be a Web Map; ${other.id} is a ${other.type}.`, "bad_argument");
				w = mapWidget(other.id, s.title ?? other.title, look, mapW.id, s.point_zoom_scale);
			}
		} else if (s.type === "indicator") w = indicatorWidget(l, s, look);
		else if (s.type === "gauge") {
			const max = s.max ?? stats[`GAUGE_${i}`];
			if (max === undefined) throw new ArcGISError("gauge: give max (the layer returned no value for it).", "bad_argument");
			w = gaugeWidget(l, s, s.max ?? Math.max(max, (s.min ?? 0) + 1), look);
		}
		else if (s.type === "pie") {
			w = pieWidget(l, s, await categories(ctx, l, fieldOf(l.info, s.field, "pie chart (field = the category)")), look);
			meta.set(w.id, { category: fieldOf(l.info, s.field, "pie"), layer: l });
		} else if (s.type === "bar" || s.type === "line") {
			const splits = s.split_by ? await categories(ctx, l, fieldOf(l.info, s.split_by, `${s.type} chart split_by`)) : [];
			w = serialWidget(l, s, s.type === "line", look, splits, profile.chart.version, profile.dashboards.version);
			meta.set(w.id, { category: fieldOf(l.info, s.field, s.type), layer: l });
		} else if (s.type === "list" && s.group_by) {
			const g = groupedListWidget(l, s, orgHome(self, ctx.props.portal), look);
			w = g.list;
			arcade.push(g.arcade);
			meta.set(w.id, { groupedBy: g.group, layer: l });
		} else if (s.type === "list") w = listWidget(l, s, look);
		else if (s.type === "table") w = tableWidget(l, s);
		else if (s.type === "details") w = detailsWidget(l, mapW?.id ?? null, s);
		else if (s.type === "legend") {
			if (!mapW) throw new ArcGISError("A legend needs a map widget (webmap_id).", "bad_argument");
			w = legendWidget(mapW.id);
		} else if (s.type === "text") w = textWidget(String(s.text ?? s.title ?? "").replace(/<\s*script/gi, ""));
		else if (s.type === "embed") w = embedWidget(s);
		else throw new ArcGISError(`Unknown widget type '${(s as any).type}'.`, "bad_argument");
		if (DATA_TYPES.has(w.type) && !meta.has(w.id)) meta.set(w.id, { layer: l });
		panelLook(w, s);
		if (s.caption && w.type !== "richTextWidget" && w.type !== "indicatorWidget") w.topCaption = caption(s.caption);
		widgets.push(w);
		placeWidget(columns, w.id, s);
	}
	// A layout written out, a named arrangement, or the three columns the widgets' types (and column / tab) give
	const placed: Placed[] = widgets.map((w, i) => ({ id: w.id, type: specs[i].type, main: w === mapW,
		name: String(specs[i].tab ?? specs[i].title ?? w.name ?? specs[i].type).trim().slice(0, 40) || specs[i].type }));
	// a number takes a strip of its column, anything else takes the rest: an even split squeezed a list to two rows
	const weightOf = (e: LayoutEntry) => {
		const id = typeof e === "string" ? e : e.tabs[0]?.id;
		const w = widgets.find((x: any) => x && x.id === id);
		return w && (w.type === "indicatorWidget" || w.type === "gaugeWidget") ? 1 : 4;
	};
	const explicitColumns = specs.some((s) => s.column !== undefined || s.tab !== undefined);
	const arrangement = args.arrangement ?? "columns";
	const desktopLayout = args.layout !== undefined ? layoutFrom(args.layout, placed)
		: arrangement === "columns"
			// no widget asked for a column or a tab: the layout gets a hierarchy instead of three even stacks
			? (explicitColumns
				? layoutFor(["left", "center", "right"].map((side) => ({ ids: columns[side as Column],
					width: side === "center" ? 0.48 : side === "left" ? 0.22 : 0.3, weights: columns[side as Column].map(weightOf) })))
				: layoutFrom(hierarchy(placed), placed))
			: layoutFrom(arrange(arrangement, placed), placed);
	// the map's own copy of each data layer, so selections can filter what the map draws
	const used = [...new Map([...widgetLayers.filter((_, i) => DATA_TYPES.has(widgets[i].type)), ...selectorLayers].map((x) => [keyOf(x), x])).values()];
	const mapWiring: MapWiring | null = mapW ? { widget: mapW, layers: used.flatMap((x) => {
		const id = x.mapId === map?.id ? String(x.source.layerId) : (mapData?.operationalLayers ?? []).find((o: any) => sameUrl(o.url, x.url))?.id;
		return id ? [{ layer: x, id: String(id) }] : [];
	}) } : null;
	const hasField = (name: string) => used.some((x) => (x.info.fields ?? []).some((f: any) => f.name.toLowerCase() === name.toLowerCase()));
	for (const lk of links) {
		if (!hasField(lk.from) || !hasField(lk.to)) {
			throw new ArcGISError(`links: '${lk.from}' and '${lk.to}' must each be a field of one of the dashboard's layers.`, "bad_argument");
		}
	}
	const range = (i: number) => (stats[`MAX_${i}`] > stats[`MIN_${i}`] ? { min: stats[`MIN_${i}`], max: stats[`MAX_${i}`] } : undefined);
	const selectors = selectorSpecs.map((sp, i) => ({ widget: selectorWidget(selectorLayers[i], sp, range(i)),
		field: fieldOf(selectorLayers[i].info, sp.field, "selector"), layer: selectorLayers[i] }));
	// The phone view has its own copies of the widgets and selectors, taken here, before anything is wired, and then
	// wired among themselves by the same rules: a widget left out of it (mobile: false) is simply not a target there.
	let phone: { widgets: any[]; selectors: any[]; entries: MobileEntry[]; ids: Map<string, string>; leftOut: string[]; wired: unknown } | null = null;
	if (args.mobile) {
		const mapOnPhone = Boolean(mapW && mainSpec?.mobile !== false);
		// a legend and a linked map show the main map: without it on the phone they have nothing to show
		const needsMap = (w: any) => w.type === "legendWidget" || (w.type === "mapWidget" && w !== mapW);
		const kept = specs.map((s, i) => ({ s, w: widgets[i] })).filter(({ s, w }) => s.mobile !== false && (mapOnPhone || !needsMap(w)));
		if (!kept.length) {
			throw new ArcGISError("mobile=true needs at least one widget in the phone view: every widget has mobile: false.", "bad_argument");
		}
		const ids = new Map<string, string>([...kept.map(({ w }) => w.id), ...selectors.map((x) => x.widget.id)].map((id) => [id, uuid()]));
		const copies: any[] = copyWithIds(kept.map(({ w }) => w), ids);
		if (!mapOnPhone) for (const w of copies) delete w.mapWidgetId; // details: the map it would zoom is not there
		const phoneMeta: WidgetMeta = new Map(kept.flatMap(({ w }) => (meta.has(w.id) ? [[ids.get(w.id)!, meta.get(w.id)!] as const] : [])));
		const phoneMap: MapWiring | null = mapOnPhone && mapWiring ? { widget: copies[kept.findIndex(({ w }) => w === mapW)], layers: mapWiring.layers } : null;
		const phoneWired = args.interactive === false ? null : wireActions(copies, phoneMap, args.extent_filter ?? true, phoneMeta, links);
		const phoneSelectors: any[] = copyWithIds(selectors.map((x) => x.widget), ids);
		wireSelectors(phoneSelectors.map((widget, i) => ({ widget, field: selectors[i].field, layer: selectors[i].layer })), copies, phoneMap,
			phoneMeta, links);
		phone = { widgets: copies, selectors: phoneSelectors, ids, wired: phoneWired ?? false,
			entries: kept.map(({ s, w }, i) => ({ id: copies[i].id, type: s.type, main: w === mapW,
				name: String(s.tab ?? s.title ?? w.name ?? s.type).trim().slice(0, 40) || s.type })),
			leftOut: specs.flatMap((s, i) => (kept.some((k) => k.w === widgets[i]) ? [] : [String(widgets[i].name ?? s.type)])) };
	}
	const wired = args.interactive === false ? null : wireActions(widgets, mapWiring, args.extent_filter ?? true, meta, links);
	const selected = wireSelectors(selectors, widgets, mapWiring, meta, links);
	// without a header the selectors have one place left: the sidebar
	const at = !showHeader ? "sidebar" : args.selectors_at ?? (selectors.length > 2 ? "sidebar" : "header");
	const sidebarTitle = args.sidebar_title ? `<p><strong><span style="font-size:16px;">${esc(args.sidebar_title)}</span></strong></p>` : "";
	// what the desktop and the phone headers share; the desktop one also holds the header's selectors
	// Dashboards 4.32 accepts "small" | "large" only: any other value renders large and clipped, so it is validated here
	const logoSize = args.logo_size ?? "small";
	if (logoSize !== "small" && logoSize !== "large") {
		throw new ArcGISError('logo_size must be "small" or "large": those are the two Dashboards accepts.', "bad_argument");
	}
	const header = { dashboardItemType: "panel", type: "header", title: args.header_title ?? title, logoSize, backgroundImageSizing: "fit-height",
		normalBackgroundImagePlacement: "left", horizontalBackgroundImagePlacement: "top", showSignOutMenu: false,
		...(look.exec ? { showMargin: true } : {}), ...(logo ? { logoImageURL: logo } : {}), ...(logoLink ? { logoURL: logoLink } : {}),
		...headerLook, menuContents: menu };
	const schema = profile.dashboards.version;
	const chartVersion = profile.chart.version;
	// the phone's widgets are copies of these, taken before the profile was read: they get the same schema
	for (const w of [...widgets, ...(phone?.widgets ?? [])]) if (w && typeof w === "object" && w.chartConfig) w.chartConfig.version = chartVersion;
	const data = { version: schema, authoringApp: "ArcGIS Dashboards", authoringAppVersion: schema, maxPaginationRecords: 50000,
		maxChartRecords: 10000, timeZone: "system",
		theme: customScheme ? { id: "user", type: "resource" } : { id: themeName, type: "defined" },
		numberPrefixOverrides: [["yotta", "Y"], ["zeta", "Z"], ["exa", "E"], ["peta", "P"], ["tera", "T"], ["giga", "G"], ["mega", "M"],
			["kilo", "k"], ["base", ""], ["deci", "d", false], ["centi", "c", false], ["milli", "m", false], ["micro", "µ", false],
			["nano", "n", false]].map(([key, symbol, enabled = true]) => ({ key, symbol, enabled })),
		...(arcade.length ? { arcadeDataSourceItems: arcade } : {}),
		desktopView: { type: "desktop", widgets, settings: { allowElementResizing: false, allowReset: false },
			layout: desktopLayout,
			...(showHeader ? { header: { ...header, selectors: at === "header" ? selectors.map((x) => x.widget) : [],
				...(args.subtitle ? { subtitle: args.subtitle, subtitlePlacement: "sameLine" } : {}) } } : {}),
			...(at === "sidebar" && selectors.length ? { sidebar: { selectors: selectors.map((x) => x.widget), type: "sidebar", title: sidebarTitle } } : {}),
			...(welcome ? { splashScreen: welcome } : {}) },
		// on a phone the subtitle goes under the title, and the selectors open from a drawer whatever the desktop uses
		...(phone ? { mobileView: { type: "mobile", widgets: phone.widgets, settings: { allowElementResizing: false, allowReset: false },
			layout: mobileLayout(phone.entries),
			...(showHeader ? { header: { ...header, ...(args.subtitle ? { subtitle: args.subtitle, subtitlePlacement: "below" } : {}) } } : {}),
			...(phone.selectors.length ? { drawer: { dashboardItemType: "panel", type: "drawer", selectors: phone.selectors } } : {}),
			...(welcome ? { splashScreen: welcome } : {}) } } : {}),
		// every mapping names a widget or selector that is in both views, and nothing else
		elementMappings: phone ? Object.fromEntries([...phone.ids].filter(([desktopId, mobileId]) =>
			[...widgets, ...selectors.map((x) => x.widget)].some((w: any) => w.id === desktopId)
			&& [...phone.widgets, ...phone.selectors].some((w: any) => w.id === mobileId))) : {} };
	const { id } = await addItem(ctx, args.folder, { type: "Dashboard", title, text: JSON.stringify(data),
		typeKeywords: phone ? "ArcGIS Dashboards,Dashboard,Mobile,Operations Dashboard" : "ArcGIS Dashboards,Dashboard,Operations Dashboard",
		tags: (args.tags ?? ["arcgis-web-mcp", "Dashboard"]).join(","),
		snippet: args.summary ?? `Dashboard of ${l.info.name ?? "a layer"}` });
	return orRemove(ctx, [id], async () => {
		if (customScheme) await addResource(ctx, id, "themes/user.json", JSON.stringify(customScheme));
		const item = await ctx.request(`${base(ctx)}/content/items/${id}`);
		return { app: itemCard(item, ctx.props.portal), open: `${orgHome(self, ctx.props.portal)}/apps/dashboards/${id}`,
			widgets: widgets.map((w) => ({ type: w.type, name: w.name })),
			data_from: used.map((x) => ({ layer: x.info.name ?? x.url, through: x.mapId ? "the web map" : "its item",
				widgets: widgets.filter((w) => meta.get(w.id)?.layer && keyOf(meta.get(w.id)!.layer!) === keyOf(x)).length,
				on_map: Boolean(mapWiring?.layers.some((m) => keyOf(m.layer) === keyOf(x))) })),
			theme, ...(themeNote ? { theme_note: themeNote } : {}), style: look.exec ? "executive" : "classic",
			...(() => {
				const unknown = { options: unknownKeys(args.options, ALLOWED_KEYS.options), colors: unknownKeys(args.colors, ALLOWED_KEYS.colors),
					welcome: unknownKeys(args.welcome, ALLOWED_KEYS.welcome), layout: unknownLayoutKeys(args.layout) };
				const kept = Object.fromEntries(Object.entries(unknown).filter(([, v]) => v.length));
				return Object.keys(kept).length ? { unknown_keys: kept } : {};
			})(),
			portal_profile: portalProfileBlock(profile),
			arrangement: args.layout !== undefined ? "custom layout" : arrangement,
			interactive: wired ?? false,
			...(selected.length ? { selectors: { at, wired: selected } } : {}),
			...(phone ? { mobile: { widgets: phone.widgets.map((w) => w.name), left_out: phone.leftOut.length ? phone.leftOut : null,
				layout: "one column: indicators and gauges on top, the map, the other widgets in tabs; selectors in a drawer",
				shown: "on phones, in place of the desktop layout" } } : {}) };
	});
}
