/**
 * What action=templates says about each kind of app: every argument that kind takes. The tool's own description and
 * schema stay short (they are sent to the model in every conversation); the detail is here, read once, when an app
 * is about to be built.
 */
import { QUESTION_TYPES } from "../portal_survey123/draft";
import { type AppKind, ICONS } from "./types";

const CONDITION = 'A condition is a value, a list of values, or {op, value, unit}: {"Role": "owner"}, {"Type": ["A", "B"]}, '
	+ '{"Cost": {"op": ">=", "value": 100}}, {"Date": {"op": "last", "value": 30, "unit": "day"}}. op = | != | > | >= | <= | in | '
	+ "not_in | not_null on text and numbers; last | before_last (value + unit hour|day|month|year) | this_year | last_year on dates.";

export const KIND_GUIDE: Record<AppKind, Record<string, string>> = {
	instant: {
		create: "webmap_id + template (default basic); options = the template's settings, checked before saving "
			+ "(action=templates with template lists them); theme light | dark; title, summary, tags, folder.",
	},
	dashboard: {
		create: "target = a feature layer item id and/or webmap_id (layer = the layer of target by index/name, or of the web map by "
			+ "title/id/index); widgets = [{type, ...}] (see widgets), or omitted for an automatic dashboard; title, summary, tags, folder.",
		conditions: CONDITION,
		widget_details: `icon (indicator) = ${ICONS.join(" | ")}, or an <svg>. list with group_by: values = [{label, field, statistic, `
			+ "color}] (up to 4) are the numbers on each row; no field = count. indicator: compare_to = the reference rows ({} = all, "
			+ "e.g. last year), compare_text = text under the value with {calculated/reference} or {calculated/percentChange}, "
			+ "higher_is_better (default true) = green at or above the reference. highlight = [{field, when: condition, color, "
			+ "background}] (up to 8). lines = [{value, to, label, color}] (up to 6). Up to 20 widgets.",
		selector_details: "Up to 8 selectors. date presets default to 24 hours, 7 days, 30 days, 12 months, then All. selectors_at "
			+ "defaults to header for up to 2 selectors, sidebar for more.",
		several_layers: "target / layer on any widget or selector = its own layer (another item, or another layer of the web map). "
			+ "Across layers, widgets filter each other through a field both have: exactly the same name, or links = [{from, to}] "
			+ "pairing two names (e.g. {from: GOV_NAME, to: governorate}); selecting a polygon on the map filters what lies inside.",
		interaction: "interactive (default true): selecting in a chart, list or table filters the other widgets and the map and "
			+ "zooms to it; selecting on the map filters them. extent_filter (default true): moving the map filters the widgets.",
		mobile: "mobile = true: one dashboard with a desktop view and a mobile view (see widgets.mobile); a widget with mobile: false "
			+ "stays on the desktop only.",
		arrangement: "How the widgets are placed. Do not give every dashboard the same shape: choose what suits the content. "
			+ "columns (default): three columns by widget type (indicators, lists, legend, text left; map, table, embed center; charts, "
			+ "details right), each widget movable with column and tab. numbers_top: indicators and gauges in a strip across the top, "
			+ "the map under it with the other widgets beside it (without a map: the others two to a row). map_focus: the map on 70% "
			+ "of the screen, numbers and the rest in a side panel. report: numbers on top, the map and charts two to a row, lists / "
			+ "tables / details in tabs below. tabs: numbers on top, everything else one tabbed panel.",
		layout: "Your own arrangement, in place of arrangement: a tree of {rows: [...]} (stacked top to bottom), {columns: [...]} "
			+ "(side by side) and {tabs: [...]} (a tabbed panel), whose entries are widget numbers (the widget's place in widgets, "
			+ "from 0) or more containers. size on an entry is its share among its siblings (any numbers: 30 and 70, or 1 and 2; entries without one take the average); "
			+ "tab names a tab (default the widget's title); group: true on rows / columns makes them one grouped panel. Every "
			+ "widget goes in exactly once. Example, numbers on top, map with a chart over a tabbed panel beside it: "
			+ '{"rows": [{"size": 14, "columns": [0, 1, 2, 3]}, {"size": 86, "columns": [{"widget": 4, "size": 65}, '
			+ '{"size": 35, "rows": [5, {"tabs": [6, 7]}]}]}]}. A list beside a map over a wide table: '
			+ '{"rows": [{"size": 65, "columns": [{"widget": 0, "size": 25}, {"widget": 1, "size": 75}]}, {"widget": 2, "size": 35}]}.',
		look: "style classic (default) | executive. theme light | dark | forest | daytime-blue | enhanced-contrast | meadow | "
			+ "midnight-blue | bright-atlas | classic-atlas | navy (another name gives light, and the answer says so); or colors = {mode light|dark, brand, background (the page), panel "
			+ "(the widgets), text, header, header_text (all #rrggbb), corners square|soft|round, spacing default|compact|spacious, "
			+ "font} for a theme of your own: give what matters, the rest is derived. Per widget: background, text_color, "
			+ "header_background, header_color (#rrggbb) and caption (a line above it). subtitle, logo_url (https image), logo_link "
			+ "(https), menu_links = [{label, url}] (up to 8, https), sidebar_title, logo_size = \"small\" (default) | \"large\" "
			+ "(the two Dashboards accepts); options.header = false for no header.",
		welcome: "welcome = {title, subtitle, text (paragraphs separated by a blank line), button (its label), once (default true: "
			+ "the viewer can choose not to see it again)}: a window shown when the dashboard opens.",
	},
	experience: {
		create: "Experience Builder. With widgets: an app built from them on a grid page with a header, every widget bound to a "
			+ "layer of webmap_id (layer = title/id/index); selecting in tables and lists zooms the map, selecting in charts filters "
			+ "the map, tables and lists. Without widgets: template = a template by name, with webmap_id bound to its maps, and "
			+ "theme_color. publish (default true); title, summary, tags, folder.",
		conditions: CONDITION,
	},
	storymap: {
		create: "blocks = [{type, ...}] in order (see blocks), or sections = [{heading, text, webmap_id}], or just webmap_id; "
			+ "cover, navigation, theme (see themes); publish (default true); title, summary, tags, folder.",
	},
	survey: {
		create: "A Survey123 draft that opens in the web designer, where Publish creates its layer. questions = [{type, label, "
			+ `choices, required}] with type ${QUESTION_TYPES.join(" | ")} (choices = strings or {value, label}; up to 60), or target = `
			+ "a layer whose fields become the questions, or neither for a default set; title, summary, tags, folder.",
	},
	fieldmaps: {
		create: "webmap_id: forms for its editable layers, built from their fields. fields = which fields, in order. form = {groups "
			+ "[{label, fields, collapsed}], hints {FIELD: text}, required [FIELD], read_only [FIELD], show_when {FIELD: {OTHER: "
			+ 'condition}} (e.g. {"REASON_OTHER": {"REASON": "Other"}}), photos true | "a label" (layers with attachments)}. '
			+ "options.overwrite_forms = true replaces forms the map already has.",
		offline: "options.offline = true turns the map's offline use on (every layer needs Sync); false turns it off; an object also "
			+ "says how: {download features_and_attachments (default) | features | none (schema only), sync features_and_attachments "
			+ "(default) | features_upload_attachments | upload_only, readonly_attachments (default true), device_basemap \"City.tpkx\" (a "
			+ "tile package copied to the device)}. options.use_in_field_maps = false hides the map from the mobile app.",
		areas: "options.areas = [{name, and one of: bookmark (a bookmark of the map) | extent [xmin, ymin, xmax, ymax] | polygon "
			+ "[[lon, lat], ...] (longitude/latitude), max_scale (how far in the basemap goes, e.g. 2257 for buildings; default: as deep "
			+ "as keeps the package small for the area's size)}]: offline map areas prepared ahead of time, so mobile workers download "
			+ "a ready package. Up to 3 per call, 16 per map. Each is made by two server jobs; packaging can take minutes, so an area may come "
			+ "back as still packaging with a job to check. Packages are stored in your content.",
		search: "options.search = {hint (the search box's text), places (default true: also find places and addresses), layers "
			+ "[{layer (title, id or position among the map's feature layers), field, exact (text: whole value instead of starts "
			+ "with)}]}: what mobile workers can search. Text and whole-number fields without a coded domain.",
		geofences: "options.geofences = [{name, layer (polygons, or points / lines with a buffer), message (the alert; {FIELD} reads "
			+ "the feature entered, e.g. \"Entering {NAME}\"), on enter (default) | exit | both, buffer (meters)}]: location alerts. A "
			+ "geofence of the same name is replaced. Geofences that start or stop location sharing are set in Field Maps Designer.",
		conditions: CONDITION,
	},
	quickcapture: {
		create: "An ArcGIS QuickCapture project: big buttons that each add a feature to target (a feature layer item; layer = its "
			+ "layer by index or name) with its attributes filled in. The buttons, their look and what they ask are in options (see "
			+ "options); webmap_id = the map shown in the app; title, summary, tags, folder.",
	},
	hub: {
		create: "An ArcGIS Hub site (an ArcGIS Enterprise Site on a portal): a public-facing web site made of sections of cards (text, "
			+ "images, maps, embedded apps and dashboards, live numbers from a layer, search), with pages. title is required; the "
			+ "content is in options (see content); colors themes it; summary, tags, folder. Creating one registers its web address, so "
			+ "the first call answers confirm_required with the address: call again with confirm = true. The site starts private.",
	},
	exb_developer: {
		create: "Registers Experience Builder Developer Edition and returns the client ID and the steps. redirect_uris defaults to "
			+ "[https://localhost:3001/].",
	},
	exb_widget: {
		create: "A custom widget for Developer Edition: custom_widget = {name, label, description, data none | layer | map | "
			+ "layer_and_map (default layer), author}; exb_version = client/package.json exb-client.version (default 1.21.0). Returns "
			+ "its files in Esri's widget layout (manifest.json, config.json, icon.svg, README.md, src/config.ts, "
			+ "src/runtime/widget.tsx, src/setting/setting.tsx, translations) as a scaffold only: it writes no local files and creates "
			+ "no ArcGIS item. Continue locally with the arcgis-exb-widget-dev skill to implement behavior, then run npm run tscheck "
			+ "from client/.",
	},
};
