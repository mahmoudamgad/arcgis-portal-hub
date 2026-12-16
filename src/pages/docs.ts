/**
 * What the documentation page says about each tool. test/pages.test.ts checks it against the real tool definitions,
 * so every tool and every action listed here exists, and every action a tool has is documented.
 */

export type Category = { id: string; name: string; summary: string; icon: string; color: string };
export type ActionDoc = { name: string; does: string; confirm?: string };
export type ToolDoc = {
	name: string;
	category: string;
	summary: string;
	actions?: ActionDoc[];
	/** For tools without an `action` argument: what you give it. */
	inputs?: ActionDoc[];
	examples: string[];
	notes?: string[];
	relatedPages?: { title: string; id: string }[];
};

export const CATEGORIES: Category[] = [
	{ id: "read", name: "Find & read", summary: "Who you are, and what is in your organization.", icon: "search", color: "blue" },
	{ id: "content", name: "Content", summary: "Items, folders, sharing and groups.", icon: "folder", color: "orange" },
	{ id: "data", name: "Data", summary: "Publish layers, query them, edit them, shape them.", icon: "layers", color: "green" },
	{ id: "apps", name: "Apps & maps", summary: "Web maps, Arcade, and the apps built on them.", icon: "map", color: "blue" },
	{ id: "power", name: "Power tools", summary: "Raw REST and several calls in one request.", icon: "bolt", color: "orange" },
	{ id: "safe", name: "Safe change", summary: "Change a portal without breaking what depends on it.", icon: "search", color: "green" },
];

export const TOOL_DOCS: ToolDoc[] = [
	{
		name: "portal_impact", category: "safe",
		summary: "What breaks if this changes. Given an item, a layer URL or a field name, it returns everything that "
			+ "references it - the web maps that draw it, the apps and dashboards built on it, the surveys and services "
			+ "related to it - with the JSON path or the dependency record that proves each link, and a severity: "
			+ "will_break, will_degrade or informational. The answer is structured, and it carries a summary a person can "
			+ "read out loud in a change meeting.",
		inputs: [
			{ name: "item_id", does: "The item to measure" },
			{ name: "layer_url", does: "A layer to measure: …/FeatureServer/0" },
			{ name: "field", does: "A field name: what reads it (popups, renderers, filters, expressions)" },
		],
		examples: ["What breaks if I change the alias of the PARCEL_ID field on the parcels layer?",
			"Which maps and apps use this item?"],
		notes: ["Read-only: it changes nothing and asks for no confirmation."],
	},
	{
		name: "portal_recipe", category: "power",
		summary: "Save a named sequence of tool calls with {{placeholders}}, list and show what is saved, and run one with "
			+ "parameters. The recipes live in the portal as one private item you own, so they follow the account. A run is "
			+ "not a shortcut: every step is gated as if called directly, and a step that needs confirmation stops the run "
			+ "until you approve that step.",
		actions: [
			{ name: "list", does: "The saved recipes, with their step count and placeholders" },
			{ name: "show", does: "One recipe in full" },
			{ name: "save", does: "Store a recipe: a name and the steps [{tool, args}]" },
			{ name: "run", does: "Run it with params; a write step stops for approval, and confirm_steps resumes that step" },
		],
		examples: ["Save this as a recipe called weekly-publish", "Run the weekly-publish recipe with folder=Projects"],
		notes: ["A recipe cannot call portal_recipe, so a saved plan cannot loop.",
			"In a read-only deployment only list and show run."],
	},
	{
		name: "portal_health", category: "safe",
		summary: "The report a manager hands upward: public items that should not be (and which of them the public can "
			+ "edit, decided by the service's own capabilities), items nobody opened in N days, broken items whose data "
			+ "source is gone, items that spend credits or storage, duplicate titles, and items whose owner left the org. "
			+ "Each area is scored and the report carries a written summary. Read-only.",
		inputs: [
			{ name: "stale_days", does: "Days without a view to count as stale; default 365" },
			{ name: "max_items", does: "Items to scan; default 200" },
			{ name: "max_checks", does: "Per-item URL checks per area; default 10" },
			{ name: "include", does: "Only these areas; default all" },
		],
		examples: ["Give me a health report on the portal", "What is public that should not be?"],
		notes: ["An area it could not check says so and is not scored, rather than scoring 100."],
	},
	{
		name: "portal_change", category: "safe",
		summary: "Change one field of a hosted layer with the impact report in front of it: alias, visible, editable, or "
			+ "delete. Anything that would break another item stops the call unless force=true. The current definition is "
			+ "saved on the service item before the change, the change is recorded next to it, and undo restores the field "
			+ "from that backup. A delete is the exception: it removes the field and its values, and undo re-creates the field "
			+ "empty.",
		actions: [
			{ name: "preview", does: "What would change, what would break, and where the undo would live" },
			{ name: "apply", does: "Save the backup, change the field, record it", confirm: "always" },
			{ name: "undo", does: "Restore the field from a backup", confirm: "always" },
			{ name: "list", does: "The changes recorded on the service item, newest first" },
		],
		examples: ["Change the alias of PARCEL_ID to Parcel number", "Undo the last change to that layer"],
		notes: ["The backup is written before the change: if it cannot be written, nothing is changed.",
			"A change that would break a map or an app needs force=true, and the preview shows which one.",
			"Deleting a field removes its values: the backup holds the definition only, and the answer says values_lost."],
	},
	{
		name: "portal_users", category: "content",
		summary: "The organization's members: list, search, inspect one, and set a role (or full name, email, description, "
			+ "disabled). Needs an administrator for the role change.",
		actions: [
			{ name: "list", does: "Members, paged" },
			{ name: "search", does: "Members by text or ArcGIS query" },
			{ name: "get", does: "One user: role, user type, level, groups" },
			{ name: "update", does: "Role, full name, email, description, disabled (before/after reported)" },
			{ name: "roles", does: "The roles a user can be given" },
		],
		examples: ["Which role does sara have?", "Make sara a publisher"],
	},
	{
		name: "portal_roles", category: "content",
		summary: "Custom roles and their privileges: list, get, the privilege catalogue, create, update, delete. "
			+ "The way to give a builder exactly the publish and share rights they need.",
		actions: [
			{ name: "list", does: "Every custom role" },
			{ name: "get", does: "One role with its privileges" },
			{ name: "privileges", does: "The privilege names to choose from" },
			{ name: "create", does: "A role with a privilege set" },
			{ name: "update", does: "Replace a role's privileges, name or description" },
			{ name: "delete", does: "Remove a custom role", confirm: "always" },
		],
		examples: ["Create a role that can publish but not share publicly", "What can the GIS Editor role do?"],
	},
	{
		name: "portal_item_create", category: "content",
		summary: "Create an item of any type from JSON, with its file resources written in the same call. "
			+ "The one tool that makes a Dashboard or an Experience Builder app out of a JSON document.",
		inputs: [
			{ name: "type", does: "ArcGIS item type, e.g. Dashboard, Web Map, Web Mapping Application (ExB)" },
			{ name: "title", does: "Item title" },
			{ name: "text", does: "The item's JSON (object or string)" },
			{ name: "resources", does: "Files to write with it, e.g. {name: 'config/config.json', text: {...}}" },
			{ name: "folder / access / tags / snippet / type_keywords", does: "Where it lands and how it is labelled" },
		],
		examples: ["Create a dashboard item from this JSON in my folder"],
	},
	{
		name: "portal_item_data_update", category: "content",
		summary: "Replace an item's JSON data: the document a Dashboard, Web Map, Experience Builder app, Web Scene or "
			+ "Feature Collection is made of. Read it first, change it, send it back whole.",
		inputs: [
			{ name: "item_id", does: "The item to write" },
			{ name: "data", does: "The complete JSON (object or string)" },
		],
		examples: ["Point this dashboard at the new layer and write the JSON back"],
	},
	{
		name: "portal_item_resources", category: "content",
		summary: "The files an item carries: list, read, write or delete one. This is where an Experience Builder app "
			+ "keeps config/config.json, and writes are uploaded as files so the JSON is not sanitized.",
		actions: [
			{ name: "list", does: "Every resource with its size and date" },
			{ name: "get", does: "One resource, parsed as JSON when it is JSON" },
			{ name: "add", does: "Write or replace one resource (multipart upload)" },
			{ name: "delete", does: "Remove one resource", confirm: "always" },
		],
		examples: ["Read config/config.json of this experience", "Write this config back"],
	},
	{
		name: "portal_item_clone", category: "content",
		summary: "Copy an item as a template: its JSON data, typeKeywords and text/JSON resources, so a cloned dashboard "
			+ "or Experience Builder app actually opens. Binary resources are skipped and reported.",
		inputs: [
			{ name: "item_id", does: "The item to copy" },
			{ name: "title / folder / access", does: "Where the copy goes and how it is shared" },
			{ name: "copy_resources", does: "Default true; max_resources default 50" },
		],
		examples: ["Clone this dashboard as a template for the north region"],
	},
	{
		name: "portal_profile", category: "read",
		summary: "What the portal is, read from the portal itself: Enterprise release, Dashboards build, the chart schema its "
			+ "charts accept, Experience Builder version, and which values were read and which estimated (with the reason).",
		examples: ["Which chart schema does this portal accept?", "Is this portal 11.5 or 12.2?", "What is estimated here?"],
	},
	{
		name: "portal_whoami", category: "read",
		summary: "Who is signed in: username, role, user type, organization, ArcGIS Online or Enterprise, and what the account can do.",
		examples: ["Who am I signed in as in ArcGIS?", "Can my account publish hosted layers?"],
	},
	{
		name: "portal_search", category: "read",
		summary: "Find items by text, exact type, owner or tags, newest first, in your organization or across public content.",
		inputs: [
			{ name: "query", does: "Text or ArcGIS query syntax, e.g. title:\"Parcels\" AND tags:roads" },
			{ name: "item_type", does: "An exact item type: Feature Service, Web Map, Dashboard..." },
			{ name: "owner", does: "A username, or \"me\"" },
			{ name: "start / max_items", does: "Paging: up to 100 results per call, continue with next_start" },
		],
		examples: ["Find my feature layers about roads.", "List the dashboards shared in my organization."],
	},
	{
		name: "portal_geocode", category: "read",
		summary: "Find places with your organization's geocoder: an address to coordinates, or coordinates to an address.",
		actions: [
			{ name: "find", does: "Places matching an address, with [longitude, latitude] and a score; country and near narrow it" },
			{ name: "reverse", does: "The address at a [longitude, latitude]" },
		],
		examples: ["Where is Cairo University?", "What is the address at 31.2357, 30.0444?"],
		notes: ["For looking up only: no credits, nothing saved. To geocode a whole table into a layer, use portal_publish with address_fields."],
	},
	{
		name: "portal_geometry", category: "read",
		summary: "Geometry work that needs no layer: project between coordinate systems, buffer, measure areas and lengths, and the distance between two geometries.",
		actions: [
			{ name: "project", does: "Geometries from one coordinate system (in_sr) to another (out_sr)" },
			{ name: "buffer", does: "A polygon a distance around each geometry; union merges them" },
			{ name: "measure", does: "Area and perimeter of polygons or boxes, length of lines" },
			{ name: "distance", does: "The distance between two geometries" },
		],
		examples: ["How many square kilometres is this polygon?", "Which schools are within 500 m of this route? (buffer, then query with it)"],
		notes: ["Runs on your organization's geometry service: no credits. Measurements are geodesic.",
			"A geometry is a [longitude, latitude] point, a [xmin, ymin, xmax, ymax] box, or Esri geometry JSON."],
	},
	{
		name: "portal_audit", category: "read",
		summary: "A read-only review of your content, or of everything you can see in your organization: sharing levels, public layers anyone can edit, unused items, credits and storage.",
		actions: [
			{ name: "summary", does: "How many items are private, shared with groups, with the organization, and with everyone" },
			{ name: "public", does: "What everyone can see, most viewed first, and which public layers anyone can edit" },
			{ name: "stale", does: "Items not modified for a number of days (365 by default), oldest first" },
			{ name: "credits", does: "The organization's credits and subscription; your credit budget and storage" },
		],
		examples: ["Which of my public layers can anyone edit?", "What have I not touched in two years?"],
		notes: ["It changes nothing. scope=org covers what you can see in the organization; administrators see all of it."],
	},
	{
		name: "portal_item", category: "content",
		summary: "Everything about one item by its id: read it, change it, move it, protect it, export it, or describe it automatically.",
		actions: [
			{ name: "get", does: "The item card, sharing, and every layer and table of a service" },
			{ name: "data", does: "The item's JSON (web map, app, dashboard)" },
			{ name: "update", does: "Title, summary, description, tags... and/or the item's JSON" },
			{ name: "move", does: "To a folder, or to the root" },
			{ name: "protect", does: "Turn on delete protection" },
			{ name: "unprotect", does: "Turn off delete protection" },
			{ name: "delete", does: "Delete the item (protected items are refused); a Hub site's web address is released with it", confirm: "always" },
			{ name: "dependencies", does: "What the item uses, and what uses it" },
			{ name: "export", does: "A feature layer to CSV, GeoJSON, Shapefile, File Geodatabase, Excel, GeoPackage or KML, with a download link; wait=false returns at once with a job" },
			{ name: "job_status", does: "Where a publish or export job stands (job_id + job_type), for a job that was not waited for" },
			{ name: "suggest_metadata", does: "A summary, description and tags inferred from the layers, fields and geometry; apply=true writes them" },
		],
		examples: ["Export the Parcels layer to a file geodatabase.", "Write a summary and tags for my Roads layer."],
	},
	{
		name: "portal_folders", category: "content",
		summary: "List, create and delete the folders of your content.",
		actions: [
			{ name: "list", does: "Your folders, including the root" },
			{ name: "create", does: "A new folder (nothing happens if it exists)" },
			{ name: "delete", does: "A folder and the items inside it", confirm: "always" },
		],
		examples: ["Create a folder called Field Survey 2026."],
	},
	{
		name: "portal_share", category: "content",
		summary: "Share items with your organization, groups or everyone, and see the sharing before and after for each item.",
		inputs: [
			{ name: "item_ids", does: "One or more item ids" },
			{ name: "level", does: "private, org, or everyone (public)", confirm: "for everyone" },
			{ name: "add_groups / remove_groups", does: "Group ids or exact titles" },
		],
		examples: ["Share the Schools layer with my Field team group."],
	},
	{
		name: "portal_groups", category: "content",
		summary: "Find, read, create, update and delete groups.",
		actions: [
			{ name: "search", does: "Groups by text" },
			{ name: "get", does: "A group's members and items" },
			{ name: "create", does: "A new group (private by default)", confirm: "for public groups" },
			{ name: "update", does: "Title, tags, description, access", confirm: "to make it public" },
			{ name: "delete", does: "The group (its items stay)", confirm: "always" },
			{ name: "add_users", does: "Members of your organization, straight in (as members or managers)" },
			{ name: "invite_users", does: "An invitation they accept themselves" },
			{ name: "remove_users", does: "Take people out of the group", confirm: "always" },
		],
		examples: ["Create a private group for the survey team.", "Add sara_gis and omar_gis to the survey team group."],
	},
	{
		name: "portal_publish", category: "data",
		summary: "Turn data into a hosted feature layer: CSV text with coordinates or addresses, GeoJSON, a public file URL, an uploaded item; overwrite an existing service; or change a layer's read/write capabilities.",
		actions: [
			{ name: "from_file", does: "csv_text, geojson_text or item_id becomes a hosted layer" },
			{ name: "from_url", does: "A public https CSV or GeoJSON file" },
			{ name: "overwrite", does: "Republish over the service named service_name" },
			{ name: "set_capabilities", does: "Query,Create,Update,Delete on layer_url" },
		],
		inputs: [
			{ name: "csv_text", does: "With latitude_field + longitude_field, or address_fields", confirm: "for addresses (geocoding credits)" },
			{ name: "geojson_text", does: "A GeoJSON feature collection" },
			{ name: "url", does: "A public https CSV or GeoJSON file" },
			{ name: "item_id", does: "An uploaded CSV, GeoJSON, Shapefile, File Geodatabase, Excel or GeoPackage" },
		],
		examples: ["Publish this CSV of cities as a hosted layer; the coordinates are in LAT and LON."],
		notes: ["Up to 5 MB of text per call; bigger files: upload them in ArcGIS, then publish with item_id.",
			"The call waits up to a minute for the publish job; wait=false returns at once with a job to check with portal_item job_status."],
	},
	{
		name: "portal_layer_read", category: "data",
		summary: "Read a feature layer or table, and change nothing: its schema, its rows (or GeoJSON), counts, statistics, "
			+ "distinct values, extent, attachments and related records.",
		actions: [
			{ name: "describe", does: "Fields, domains, capabilities, count, view filter, relationships" },
			{ name: "query", does: "Rows, up to 1,000 per call, dates in ISO UTC; format=geojson returns a GeoJSON FeatureCollection" },
			{ name: "count", does: "How many rows match" },
			{ name: "stats", does: "sum / avg / min / max / count / stddev, grouped or not" },
			{ name: "distinct", does: "The distinct values of a field (or combinations of several)" },
			{ name: "extent", does: "How many features match and the box that holds them" },
			{ name: "attachments", does: "Each feature's files: names, types, sizes, links" },
			{ name: "related", does: "Records related through a relationship" },
		],
		examples: ["What fields does the Parcels layer have?", "Total population by district.",
			"How many schools are within 2 km of 31.24, 30.04?"],
		notes: ["Read-only: it cannot change a layer.",
			"A numeric layer is a layer id first, and a position only when no id matches - and the result says which.",
			"query, count, stats, distinct and extent also filter by place: a point, a box or any geometry, optionally within a distance of it.",
			"Answers are capped by size as well as by rows (max_chars): a truncated answer says so, and next_offset continues it."],
	},
	{
		name: "portal_layer", category: "data",
		summary: "Change a feature layer: shape its schema, edit its data, and write Arcade into the apps that show it.",
		actions: [
			{ name: "add_field", does: "New fields (text, integers, doubles, dates, GUIDs)" },
			{ name: "delete_field", does: "Remove fields and their data", confirm: "always" },
			{ name: "capabilities", does: "Query, editing, sync, export settings", confirm: "with a before/after diff" },
			{ name: "renderer", does: "A style built from the data: unique values, class breaks, or simple" },
			{ name: "labels", does: "Labels from a field or an Arcade expression" },
			{ name: "create_view", does: "A read-only view with a filter and chosen fields" },
			{ name: "enable_attachments", does: "Let features carry files" },
			{ name: "edit", does: "Adds, updates and deletes in batches; dry_run shows the changes first", confirm: "for deletes" },
			{ name: "calculate", does: "Set a field for the rows that match", confirm: "always" },
			{ name: "truncate", does: "Delete every row of a hosted layer", confirm: "always" },
			{ name: "append", does: "Add the rows of an uploaded CSV, Excel, GeoJSON, Shapefile or File Geodatabase item as a server job; upsert updates rows that already exist; dry_run previews", confirm: "always" },
			{ name: "add_attachment", does: "Attach a file (base64 or text) to a feature" },
			{ name: "delete_attachments", does: "Remove a feature's attachments", confirm: "always" },
			{ name: "arcade_templates", does: "Ready-made Arcade expressions for popups, labels, forms, styles and dashboards; values fills their placeholders" },
			{ name: "arcade_check", does: "Brackets, strings, field names, the context's $ variables, and SQL habits such as AND or <>" },
			{ name: "arcade_popup", does: "A computed field in a layer's popup" },
			{ name: "arcade_label", does: "Labels from an expression on a map layer" },
			{ name: "arcade_form", does: "A Field Maps form field: calculated, visible, required or editable when the expression is true" },
		],
		examples: ["Color the parcels by land use.", "Set STATUS to Done where POP is over 40.",
			"Attach this PDF to feature 12."],
		notes: ["Every write confirms with a before/after preview and is audited.",
			"Reading is portal_layer_read, which cannot change anything."],
	},
	{
		name: "portal_map", category: "apps",
		summary: "Build and edit web maps from your layers, with popups, styles, filters and a basemap from your organization.",
		actions: [
			{ name: "create", does: "A web map from item ids or layer URLs, on your organization's basemap" },
			{ name: "describe", does: "Its layers, styles, filters and basemap" },
			{ name: "add_layers", does: "More layers" },
			{ name: "remove_layers", does: "Layers by title, id, URL or position" },
			{ name: "popup", does: "Which fields a layer's popup shows" },
			{ name: "renderer", does: "A layer's style in this map" },
			{ name: "filter", does: "A layer's definition expression in this map" },
			{ name: "basemap", does: "Any basemap of your organization's gallery" },
		],
		examples: ["Make a web map of the schools on the gray basemap with popups for NAME and STUDENTS."],
	},
	{
		name: "portal_app", category: "apps",
		summary: "Apps built from your maps and layers: Instant Apps, Dashboards, Experience Builder, StoryMaps, Survey123, Field Maps, and Experience Builder Developer Edition.",
		actions: [
			{ name: "templates", does: "A kind's guide (every argument it takes) and its templates: Instant Apps from your org's gallery (with their settings), Experience Builder templates, StoryMaps themes and blocks, dashboard widgets" },
			{ name: "create", does: "Builds the app and returns its item and the link to open it" },
		],
		inputs: [
			{ name: "kind=instant", does: "An Instant App of a web map from any template (Basic, Sidebar...); options are the template's own settings, checked against it" },
			{ name: "kind=dashboard", does: "An interactive dashboard of a layer: indicators (compared with last year or any reference), gauges, pie / bar / line charts (by date, split into stacked series, with target lines), list, table (cells coloured by condition), map, legend, details, embedded pages and images, in tabs if you like; category / date / number selectors in the header or a sidebar; filters on text, numbers and dates; widgets on several layers (each widget its own layer, filtering across layers through a shared or linked field, and by area when a polygon is selected on the map); selecting in one widget filters the others and the map; automatic when no widgets are given; arranged the way you choose (numbers on top, map focus, report, tabs, or a layout written out as rows, columns and tabs with sizes), in a theme of your own colours, with panels that carry their own colours, a welcome window, and no header if you like; mobile=true adds a phone view (one column: numbers, the map, the rest in tabs) to the same dashboard" },
			{ name: "kind=experience", does: "An Experience Builder app built from the widgets you list (map, legend, layer list, basemaps, tables, bar / line / pie charts, lists, filters that preset or ask for values, live numbers, feature details, text, images, embedded pages) on a grid page with a header, each bound to a layer of your web map, with selections zooming the map and charts filtering it; or one of 50 templates with your web map in its maps; your theme and brand colour" },
			{ name: "kind=storymap", does: "A story of blocks: headings, rich text, quotes, lists, images, maps, embeds, video, buttons, big numbers, swipe comparisons, sidecar slides and timelines, with a cover image and a navigation bar, in one of six themes" },
			{ name: "kind=quickcapture", does: "An ArcGIS QuickCapture project on a feature layer: buttons that each add a feature with its attributes filled in (one per value of a field, one per layer, or the ones you list), in titled groups, with colours, photos, questions asked on press, and the map shown in the app" },
			{ name: "kind=hub", does: "An ArcGIS Hub site (an Enterprise Site on a portal): sections of cards (text, images, maps, embedded apps and dashboards, live statistics of a layer, search, spacers) with background colours or images, extra pages linked from the menu, and theme colours; its web address is registered when it is made", confirm: "always" },
			{ name: "kind=survey", does: "A Survey123 draft that opens in the web designer (portal_survey123 also makes XLSForms for Connect)" },
			{ name: "kind=fieldmaps", does: "A web map ready for Field Maps: forms from the layers' fields with groups, hints, required and read-only fields, fields shown only when others meet a condition, and a photo element; offline behaviour (what is downloaded and synced), offline map areas from a bookmark, an extent or a polygon, feature search, and geofences that alert on entering or leaving a layer's features" },
			{ name: "kind=exb_developer", does: "Registers Experience Builder Developer Edition and returns its client ID and setup steps" },
			{ name: "kind=exb_widget", does: "A starter scaffold for an Experience Builder Developer Edition widget; returns files and an arcgis-exb-widget-dev hand-off, but writes nothing locally or in ArcGIS. Install the skill from the README instructions, or inspect matching SDK samples, add focused tests, and run npm run tscheck from client/" },
		],
		examples: ["Make a dashboard of the inspections layer with a count, a pie by status and a table.",
			"An interactive dashboard of the users layer: owners and users counts in tabs, a pie by governorate, sign-ups per day.",
			"An executive-style dashboard: counts with icons, a list per city with totals, a heatmap tab next to the map.",
			"A dashboard with a sidebar of filters (status, last 7 / 30 days, minimum cost), this year's count vs last year, and a gauge of work done.",
			"An Experience Builder app of my sites map: filters and counts on the left, the map in the middle, charts on the right, a table at the bottom.",
			"Create a Sidebar Instant App of my parks map.", "Build a story about the river project with the flood map in the middle."],
		notes: ["Apps are created private in your content; share them with portal_share.",
			"Experience Builder custom widgets are local scaffolds, not ArcGIS items. Install the full skill folder at `.github/skills/arcgis-exb-widget-dev/`; remote MCP users can copy it from [the repository skill folder](https://github.com/mahmoudamgad/arcgis-portal-hub/tree/main/.github/skills/arcgis-exb-widget-dev). Full setup and fallback steps are in the [README widget skill guide](https://github.com/mahmoudamgad/arcgis-portal-hub#installing-the-experience-builder-widget-skill).",
			"Every app is written in shapes read from real items or the ArcGIS API for Python; what could not be verified is left to the app's builder: story images are linked by URL, surveys have no repeats, Experience Builder templates' widgets other than maps get their layers in the builder (apps built from widgets have them bound)."],
		relatedPages: [{ title: "Agent Skills", id: "agent-skills" }],
	},
	{
		name: "portal_solutions", category: "apps",
		summary: "ArcGIS Solutions, read only: find a ready-made solution in Esri's catalogue, see what deploying it would create, and see what is deployed in your organization.",
		actions: [
			{ name: "search", does: "Esri's catalogue of solutions by text, most viewed first" },
			{ name: "describe", does: "A solution's items by type and how to deploy it; or, for a deployment, the real items it is made of" },
			{ name: "deployed", does: "The solutions deployed in your organization" },
		],
		examples: ["Is there an ArcGIS Solution for reporting potholes? What would it create?", "Which solutions are deployed in my organization?"],
		notes: ["Deploying is done in the ArcGIS Solutions app: a solution is a dozen or more items that depend on each other."],
	},
	{
		name: "portal_survey123", category: "apps",
		summary: "Survey123 surveys both ways: in the browser with the web designer, or as an XLSForm Excel file for Survey123 Connect; plus every link to open and manage a survey.",
		actions: [
			{ name: "create", does: "A survey draft with its questions that opens in the Survey123 web designer; Publish there adds the layer" },
			{ name: "publish", does: "A published survey, ready to fill in, made from an XLSForm the way Survey123 Connect publishes: the form, its layer and the form view" },
			{ name: "xlsform", does: "An XLSForm Excel file for Survey123 Connect, checked by Survey123's own converter and saved in your content to download" },
			{ name: "info", does: "Status, questions, layer and records, and the links: open in browser, open in the Survey123 app, manage in the website, edit in the web designer or in Connect" },
		],
		inputs: [
			{ name: "questions", does: "[{type, label, choices, required, hint}]: text, textarea, number, integer, date, datetime, single, dropdown, multi, email, image, note, geopoint; with publish / xlsform also time, barcode, signature, file, audio, geotrace (a line layer), geoshape (a polygon layer), rank, calculate, hidden" },
			{ name: "questions (publish / xlsform)", does: "name, group, relevant, constraint + constraint_message, calculation, default, appearance, read_only, required_message, choice_filter (choices with a filter): the XLSForm columns, checked by Survey123's converter" },
			{ name: "pages", does: "publish / xlsform: each group on its own page" },
			{ name: "target", does: "A layer whose fields become the questions (coded values become a dropdown)" },
		],
		examples: ["Make a site inspection survey with a condition question, a photo and the location.",
			"Publish a damage survey: status, then cost only when damaged (no negatives), a VAT calculation, a signature, on two pages.",
			"Give me an XLSForm of the poles layer for Survey123 Connect.", "Show me the links of my inspection survey."],
		notes: ["Without questions or a layer, a survey starts with location, name, date, notes and photo.",
			"Don't press ArcGIS's Publish button on the XLSForm's Excel item: that publishes the sheet as a table. Use publish, or Survey123 Connect."],
	},
	{
		name: "portal_rest", category: "power",
		summary: "Any ArcGIS REST request with your sign-in, for what the other tools do not cover.",
		inputs: [
			{ name: "path", does: "Relative to your portal's sharing/rest, or a full URL on your portal or its services" },
			{ name: "method", does: "GET (a read on most endpoints) or POST", confirm: "for POSTs that change things, and for GETs that submit work or change state" },
			{ name: "file", does: "With a POST: a file sent as multipart, e.g. an item resource (ArcGIS sanitizes resources sent as text)" },
		],
		examples: ["Show my organization's helper services."],
		notes: ["A GET is not always a read: a geoprocessing task's submitJob or execute starts a job over GET, and the admin endpoints (start, stop, delete, refresh) change state through GET as well. Both need confirm, are audited, and the answer says when a job was submitted."],
	},
	{
		name: "portal_server", category: "power",
		summary: "An ArcGIS Server's services, and the calls that change them: list, describe, status, start, stop, delete.",
		actions: [
			{ name: "services", does: "The services on the server, or in one folder" },
			{ name: "describe", does: "One service: its type, capabilities, layers and tables" },
			{ name: "status", does: "Its configured state and instance count" },
			{ name: "start", does: "Start a stopped service", confirm: "with a before/after preview" },
			{ name: "stop", does: "Stop a running service", confirm: "with a before/after preview" },
			{ name: "delete", does: "Delete a service from the server", confirm: "irreversible: the service has to be published again" },
		],
		examples: ["Which services does gis.example.com/server run, and is Parcels/MapServer started?"],
		notes: ["mode=portal uses your portal sign-in for a federated server; mode=standalone needs the server's own token.",
			"The server host must be the portal's own, a federated server the portal names, or a host in ARCGIS_EXTRA_HOSTS."],
		relatedPages: [{ title: "ArcGIS Server administration", id: "server-admin" }],
	},
	{
		name: "portal_geoprocessing", category: "power",
		summary: "Geoprocessing: the GP services on a server, their tasks, and running one as a job you can poll.",
		actions: [
			{ name: "services", does: "The GP services on the server, or in one folder" },
			{ name: "describe", does: "One GP service and its tasks" },
			{ name: "task", does: "A task's parameters, with which are required" },
			{ name: "submit", does: "Run a task as a job", confirm: "a job costs server time and can write data" },
			{ name: "status", does: "Poll a job: its status and messages" },
			{ name: "result", does: "A finished job's results, each one fetched" },
		],
		examples: ["Export a web map to PDF with the PrintingTools GP service."],
		notes: ["Submitting answers with the job id; poll action=status, then read action=result."],
		relatedPages: [{ title: "Geoprocessing", id: "geoprocessing" }],
	},
	{
		name: "portal_batch", category: "power",
		summary: "Up to 10 tool calls in one request, each reusing earlier results: a whole workflow in a single round trip.",
		inputs: [
			{ name: "calls", does: "[{tool, args}, ...]; {{call0.data.items.0.id}} reuses an earlier result" },
			{ name: "parallel", does: "Run independent calls at the same time" },
		],
		examples: ["Publish this CSV, add a STATUS field, and make a web map of it."],
		notes: ["Each call is checked as if it ran alone; a call that needs confirmation stops the batch with its preview."],
	},
];
