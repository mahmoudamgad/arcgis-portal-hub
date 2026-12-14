/**
 * ArcGIS Hub sites (ArcGIS Enterprise Sites on a portal) and their pages.
 * How a site is made follows @esri/hub-common 31.0.0, the library the Hub app itself uses (createSite): the address is
 * checked and registered with the Hub domain service (GET / POST https://hub.arcgis.com/api/v3/domains, the token in
 * the Authorization header), whose answer carries the site's clientKey; the item is added first and updated after.
 * An Enterprise portal has no domain service: the subdomain is the typeKeyword hubsubdomain|<name>, the address is
 * <portal>/apps/sites/#/<name>, and the client id is "arcgisonline".
 * What a site holds is shaped like 52 public sites (and 50 pages) read from ArcGIS Online in 2026-12; the 13 made by
 * the current Hub app all have: item properties {orgUrlKey, defaultHostname, customHostname, clientId, subdomain,
 * schemaVersion 1.9}; data {values, feeds, settings.features, telemetry.consentNotice, catalogV2, useCatalogV2};
 * values {title, subdomain, defaultHostname, clientId, uiVersion "2.4", capabilities, theme, map, defaultExtent, pages
 * [{id, title, slug}], layout {sections, header, footer}, contentViews}. A section is {containment, isFooter, style
 * {background, rowLayout, color}, visibility, rows [{cards [{component {name, settings}, width 1-12}]}]}; each card's
 * settings below are the most common ones of that card in those sites.
 * Deleting a site follows hub-common's deleteSite: on ArcGIS Online its domain records go first (DELETE
 * /domains/?siteId=<id>), then the item; portal_item action=delete does that through the two helpers at the end of
 * this file. Checked against the live service (2026-12): GET /domains?siteId=<id> answers a list, empty when none.
 * Left to the Hub editor: teams and groups (hub-common 31 creates none), custom domains, events, discussions,
 * galleries and catalogs of content.
 */
import { ArcGISError } from "../../arcgis";
import { cleanup, type Ctx } from "../shared/context";
import { itemCard } from "../shared/format";
import { addItem, deleteItem, portalSelf, updateItem } from "../shared/items";
import { base, getItem, ID_RE, requireAllowed, serviceLayers } from "../shared/lookup";
import { requireConfirm } from "../shared/safety";
import { color } from "./dashboard-layout";
import type { AppArgs } from "./types";

export const HUB_HOST = "hub.arcgis.com";
export const CARD_TYPES = ["text", "image", "map", "app", "embed", "stat", "search", "spacer"] as const;
const STATISTICS = ["count", "sum", "avg", "min", "max"] as const;
const MAX_SECTIONS = 20;
const MAX_PAGES = 5;

export type CardSpec = { type: (typeof CARD_TYPES)[number]; width?: number; text?: string; url?: string; alt?: string; caption?: string; link?: string;
	webmap_id?: string; item_id?: string; title?: string; height?: number; legend?: boolean; target?: string; layer?: string | number; field?: string;
	statistic?: (typeof STATISTICS)[number]; where?: string; color?: string; placeholder?: string };
export type SectionSpec = { background?: string; image?: string; text_color?: string; rows?: CardSpec[][]; cards?: CardSpec[] };
export type PageSpec = { title: string; sections?: SectionSpec[] };
export type SiteColors = { header?: string; header_text?: string; background?: string; text?: string; link?: string; button?: string; button_text?: string };

const bad = (message: string) => new ArcGISError(message, "bad_argument");
const https = (value: unknown, what: string) => {
	const v = String(value ?? "").trim();
	if (!/^https:\/\/\S+$/i.test(v)) throw bad(`${what} must be an https link.`);
	return v;
};
/** A card id as the Hub editor makes them: "c" and eight letters or digits. */
const cardId = () => `c${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("")}`;

/** As hub-common's slugify: lower case, anything but letters, digits and hyphens to a hyphen; a name with none is "site". */
export function slugify(name: string): string {
	return String(name).trim().toLowerCase().replace(/['"]/g, "").replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "site";
}

// --- cards ---------------------------------------------------------------------------------------------------------

type Resolved = Map<string, { item: any; layers?: any[] }>;

function card(spec: CardSpec, width: number, what: string, known: Resolved): Record<string, unknown> {
	const wrap = (name: string, settings: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ component: { name, settings: { ...settings, cardId: cardId() } },
		...extra, width });
	const height = (fallback: number) => {
		const h = spec.height === undefined ? fallback : Number(spec.height);
		if (!(h >= 50 && h <= 2000)) throw bad(`${what}: height is 50 to 2000 (pixels).`);
		return String(Math.round(h));
	};
	switch (spec.type) {
		case "text": {
			const text = String(spec.text ?? "").replace(/<\s*script/gi, "&lt;script");
			if (!text.trim()) throw bad(`${what}: text is required (markdown or HTML).`);
			return wrap("markdown-card", { schemaVersion: 2.1, markdown: text });
		}
		case "image":
			return wrap("image-card", { src: https(spec.url, `${what}.url`), fileSrc: "", cropSrc: "", alt: String(spec.alt ?? ""), caption: String(spec.caption ?? ""),
				captionAlign: "center", hyperlink: spec.link === undefined ? "" : https(spec.link, `${what}.link`), hyperlinkTabOption: "new", isUrl: true, isFile: false,
				state: "valid", display: { position: { x: "center", y: "center" }, reflow: false } });
		case "spacer":
			return wrap("spacer-card", { height: Number(height(100)) }, { settings: { height: 100 } });
		case "search":
			return wrap("search-card", { browseButtonText: "Browse", browseButtonStyle: "solid", showBrowseButton: false, showLocation: false, size: "medium",
				searchPlaceholder: String(spec.placeholder ?? "Search...").slice(0, 80) });
		case "embed":
			return wrap("iframe-card", { src: https(spec.url, `${what}.url`), height: height(700), scrollable: true, shareable: false, mobileShareable: true,
				shareableOnHover: true, mobileShareableOnHover: true });
		case "map": {
			const item = known.get(String(spec.webmap_id))!.item;
			return wrap("webmap-card", { webmap: item.type === "Web Map" ? item.id : null, webscene: item.type === "Web Scene" ? item.id : null,
				title: String(spec.title ?? item.title), titleAlign: "left", height: height(400), showTitle: spec.title !== undefined, enableMapLegend: spec.legend === true,
				mobileItem: null, mobileWebmap: null, mobileWebscene: null, mobileTitle: "New Map", mobileTitleAlign: "left", mobileHeight: 500, mobileShowTitle: true,
				mobileEnableMapLegend: false });
		}
		case "app":
			return wrap("app-card", { itemId: known.get(String(spec.item_id))!.item.id, itemUrl: "", itemTitle: "", title: "", page: "", height: height(700),
				scrollable: false, mobileItem: "", mobileItemId: "", mobileItemTitle: "", mobileTitle: "", mobileHeight: 500, mobileScrollable: true, shareable: false,
				mobileShareable: true, shareableOnHover: true, mobileShareableOnHover: true });
		case "stat": {
			const { item, layers } = known.get(`${spec.target}|${spec.layer ?? 0}`)!;
			const layer = layers![0];
			const info = layer.info;
			const statistic = spec.statistic ?? "count";
			if (!STATISTICS.includes(statistic)) throw bad(`${what}: statistic must be ${STATISTICS.join(" | ")}.`);
			const name = spec.field ?? (statistic === "count" ? info.objectIdField : undefined);
			const field = (info.fields ?? []).find((f: any) => String(f.name).toLowerCase() === String(name ?? "").toLowerCase());
			if (!field) throw bad(`${what}: ${name ? `'${info.name}' has no field '${name}'` : `field is required for ${statistic}`}.`);
			return wrap("summary-statistic-card", { url: layer.url, statFieldName: field.name, statFieldType: field.type, statType: statistic, statValueAlign: "center",
				statValueColor: spec.color === undefined ? "#1F3A4D" : color(spec.color, `${what}.color`), decimalPlaces: 0, title: String(spec.title ?? info.name),
				titleAlign: "center", leadingText: "", trailingText: "", trailingTextAlign: "center", formatNumberGroupings: true, showAsCurrency: false, currencyCode: "USD",
				timeout: 30, itemId: item.id, itemTitle: item.title, layerId: layer.id, layerName: info.name, where: String(spec.where ?? ""), hideSource: true });
		}
		default:
			throw bad(`${what}: type must be ${CARD_TYPES.join(" | ")}.`);
	}
}

/** The items the cards of a layout point at, each read once, before anything is created. */
async function resolve(ctx: Ctx, sections: SectionSpec[], what: string): Promise<Resolved> {
	const known: Resolved = new Map();
	const cards = sections.flatMap((s, i) => rowsOf(s, `${what}[${i}]`).flat());
	for (const c of cards) {
		if (c.type === "map" || c.type === "app") {
			const id = String((c.type === "map" ? c.webmap_id : c.item_id) ?? "");
			if (!ID_RE.test(id)) throw bad(`${what}: a ${c.type} card needs ${c.type === "map" ? "webmap_id" : "item_id"} (an item id).`);
			if (known.has(id)) continue;
			const item = await getItem(ctx, id);
			if (c.type === "map" && !["Web Map", "Web Scene"].includes(item.type)) throw bad(`${what}: a map card shows a Web Map or Web Scene; ${id} is a ${item.type}.`);
			known.set(id, { item });
		} else if (c.type === "stat") {
			const key = `${c.target}|${c.layer ?? 0}`;
			if (known.has(key)) continue;
			if (!ID_RE.test(String(c.target ?? ""))) throw bad(`${what}: a stat card needs target (a feature layer item id).`);
			const item = await getItem(ctx, String(c.target));
			if (!item.url) throw bad(`${what}: ${item.id} (${item.type}) is not a feature layer.`);
			ctx.trust(item.url); // the item was read from this portal: its service host is part of the portal
			await requireAllowed(ctx, item.url);
			const { candidates } = await serviceLayers(ctx, item.url);
			const ref = c.layer ?? 0;
			const hit = typeof ref === "number" || /^\d+$/.test(String(ref)) ? candidates[Number(ref)] : candidates.find((x: any) => String(x.name).toLowerCase() === String(ref).toLowerCase());
			if (!hit) throw bad(`${what}: '${item.title}' has no layer '${ref}'.`);
			known.set(key, { item, layers: [{ ...hit, info: await ctx.request(hit.url) }] });
		}
	}
	return known;
}

function rowsOf(s: SectionSpec, what: string): CardSpec[][] {
	if (!s || typeof s !== "object") throw bad(`${what}: a section is {rows: [[card, ...], ...]} or {cards: [card, ...]}.`);
	const rows = s.rows ?? (s.cards ? s.cards.map((c) => [c]) : []);
	if (!Array.isArray(rows) || !rows.length || rows.some((r) => !Array.isArray(r) || !r.length)) {
		throw bad(`${what}: give rows (each a list of cards side by side) or cards (each on its own row).`);
	}
	return rows;
}

/** A section: its background (a colour, or an image under a dark veil) and its rows of cards, twelve columns wide. */
export function section(s: SectionSpec, what: string, known: Resolved) {
	const rows = rowsOf(s, what);
	const image = s.image === undefined ? null : https(s.image, `${what}.image`);
	const fill = s.background === undefined ? null : color(s.background, `${what}.background`);
	const background = image
		? { isFile: false, isUrl: true, state: "valid", display: {}, transparency: 50, position: { x: "center", y: "center" }, color: fill ?? "#000000", image }
		: { isFile: false, isUrl: true, state: "", display: {}, transparency: 0, position: { x: "center", y: "center" }, color: fill ?? "transparent" };
	const text = s.text_color === undefined ? (image ? "#ffffff" : null) : color(s.text_color, `${what}.text_color`);
	return { containment: "fixed", isFooter: false, style: { background, ...(text ? { color: text } : {}), rowLayout: "box" }, visibility: { access: "default", groups: [] },
		rows: rows.map((row, r) => {
			if (row.length > 6) throw bad(`${what}.rows[${r}]: at most 6 cards side by side.`);
			const given = row.map((c) => (c.width === undefined ? undefined : Math.trunc(Number(c.width))));
			if (given.some((w) => w !== undefined && !(w >= 1 && w <= 12))) throw bad(`${what}.rows[${r}]: width is 1 to 12 (twelfths of the row).`);
			const free = 12 - given.reduce((a: number, w) => a + (w ?? 0), 0);
			const open = given.filter((w) => w === undefined).length;
			if (free < open) throw bad(`${what}.rows[${r}]: the cards' widths add up to more than 12.`);
			const each = open ? Math.floor(free / open) : 0;
			return { cards: row.map((c, i) => card(c, given[i] ?? each, `${what}.rows[${r}][${i}]`, known)) };
		}) };
}

/** What a new site shows when no sections are given: its name over a line of text, ready to be edited. */
const defaultSections = (title: string, summary: string | undefined): SectionSpec[] => [
	{ background: "#1f3a4d", text_color: "#ffffff", cards: [{ type: "spacer", height: 60 }, { type: "text", text: `<h1>${escapeHtml(title)}</h1>` },
		...(summary ? [{ type: "text" as const, text: `<p>${escapeHtml(summary)}</p>` }] : []), { type: "spacer", height: 60 }] },
	{ cards: [{ type: "text", text: "<h2>About</h2><p>Tell people what they will find here.</p>" }] },
];
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function theme(c: SiteColors = {}) {
	const pick = (value: string | undefined, what: string, fallback: string) => (value === undefined ? fallback : color(value, `colors.${what}`));
	const header = { background: pick(c.header, "header", "#fff"), text: pick(c.header_text, "header_text", "#000000") };
	return { header, body: { background: pick(c.background, "background", "#fff"), text: pick(c.text, "text", "#4c4c4c"), link: pick(c.link, "link", "#0079c1") },
		button: { background: pick(c.button, "button", "#0079c1"), text: pick(c.button_text, "button_text", "#fff") }, logo: { small: "" },
		fonts: { base: { url: "", family: "Avenir Next" }, heading: { url: "", family: "Avenir Next" } }, globalNav: { ...header } };
}

// --- the site ------------------------------------------------------------------------------------------------------

/** The first subdomain not taken: the name, then name-1, name-2... ArcGIS Online asks the Hub domain service; a portal searches its site keywords. */
async function freeSubdomain(ctx: Ctx, wanted: string, urlKey: string): Promise<string> {
	for (let i = 0; i < 6; i++) {
		const sub = i ? `${wanted}-${i}` : wanted;
		if (ctx.props.isPortal) {
			const res = await ctx.request(`${base(ctx)}/search`, { q: `typekeywords:"hubsubdomain|${sub}"`, num: 20 });
			if (!((res.results ?? []) as any[]).some((r) => (r.typeKeywords ?? []).includes(`hubsubdomain|${sub}`))) return sub;
		} else if ((await ctx.hub!("GET", `/domains/${sub}-${urlKey}.${HUB_HOST}`)).status === 404) return sub;
	}
	throw new ArcGISError(`The address '${wanted}' and its next five variants are taken; give another in options.subdomain.`, "conflict");
}

export async function createHubSite(ctx: Ctx, args: AppArgs) {
	const o = (args.options ?? {}) as Record<string, any>;
	const online = !ctx.props.isPortal;
	if (online && !ctx.hub) throw new ArcGISError("The Hub API is not reachable from this deployment.", "unsupported");
	const title = String(args.title ?? "").trim();
	if (!title) throw bad("title is required: the site's name.");
	const self = await portalSelf(ctx);
	const urlKey = String(self.urlKey ?? "").toLowerCase();
	if (online && !urlKey) throw new ArcGISError("Hub sites need an organization account (yours has no organization address).", "unsupported");

	// everything about the content is checked, and its items read, before any address is looked up or anything is made
	const siteSections: SectionSpec[] = o.sections ?? defaultSections(title, args.summary);
	const pages: PageSpec[] = o.pages ?? [];
	if (!Array.isArray(siteSections) || !siteSections.length || siteSections.length > MAX_SECTIONS) throw bad(`options.sections is a list of 1 to ${MAX_SECTIONS} sections.`);
	if (!Array.isArray(pages) || pages.length > MAX_PAGES) throw new ArcGISError(`At most ${MAX_PAGES} pages per call.`, "too_many");
	const known = await resolve(ctx, siteSections, "options.sections");
	const builtSections = siteSections.map((s, i) => section(s, `options.sections[${i}]`, known));
	const builtPages: { title: string; slug: string; sections: unknown[] }[] = [];
	for (const [i, p] of pages.entries()) {
		const name = String(p?.title ?? "").trim();
		if (!name) throw bad(`options.pages[${i}]: title is required.`);
		const specs: SectionSpec[] = p.sections ?? [{ cards: [{ type: "text", text: `<h1>${escapeHtml(name)}</h1>` }] }];
		const pageKnown = await resolve(ctx, specs, `options.pages[${i}].sections`);
		let slug = slugify(name);
		while (builtPages.some((b) => b.slug === slug)) slug = `${slug}-${builtPages.length + 1}`;
		builtPages.push({ title: name, slug, sections: specs.map((s, k) => section(s, `options.pages[${i}].sections[${k}]`, pageKnown)) });
	}
	const colors = theme(args.colors as SiteColors | undefined);

	const wanted = slugify(String(o.subdomain ?? title));
	const room = online ? 63 - (urlKey.length + 1) : 63;
	if (wanted.length > room) throw bad(`The address '${wanted}' is too long (${room} characters at most); give a shorter options.subdomain.`);
	const subdomain = await freeSubdomain(ctx, wanted, urlKey);
	const hostname = online ? `${subdomain}-${urlKey}.${HUB_HOST}` : "";
	const url = online ? `https://${hostname}` : `${ctx.props.portal.replace(/\/+$/, "")}/apps/sites/#/${subdomain}`;
	requireConfirm(args.confirm, `Creating the ${online ? "Hub" : "Enterprise"} site '${title}' at ${url}`,
		{ title, address: url, sections: builtSections.length, pages: builtPages.map((p) => p.title) },
		online ? "This registers the address with ArcGIS Hub. The site is private until you share it." : "The site is private until you share it.");

	const now = new Date().toISOString();
	const values: Record<string, any> = { title, defaultHostname: hostname, customHostname: "", subdomain, faviconUrl: "", uiVersion: "2.4", clientId: "",
		map: { basemaps: { primary: self.defaultBasemap ?? {} } }, defaultExtent: self.defaultExtent ?? {}, pages: [] as unknown[], theme: colors,
		layout: { sections: builtSections,
			header: { component: { name: "site-header", settings: { fullWidth: false, iframeHeight: "150px", iframeUrl: "", links: [], logoUrl: "", title, markdown: "",
				headerType: "default", schemaVersion: 3, showLogo: true, showTitle: true, logo: { display: {}, state: "valid" }, shortTitle: "", menuLinks: [] as unknown[],
				socialLinks: { facebook: {}, twitter: {}, instagram: {}, youtube: {} } } }, showEditor: false },
			footer: { component: { name: "site-footer", settings: { footerType: "none", markdown: "", schemaVersion: 2.1 } }, showEditor: false } },
		capabilities: ["api_explorer", "pages", "my_data", "social_logins", "json_chart_card", "document_iframes", "items_view", "app_page", "globalNav",
			...(online ? ["socialSharing"] : [])],
		contentViews: { sidePanelOpen: { app: true, map: true, dataset: true, document: true, feedback: true } }, updatedAt: now, updatedBy: ctx.props.username };
	const data = { values, feeds: {}, settings: { features: { "hub:site:events": false, "hub:site:content": true, "hub:site:discussions": false,
		"hub:site:feature:follow": true, "hub:site:feature:discussions": true, "hub:feature:ai-assistant": false } },
	telemetry: { consentNotice: { allowPrivacyConfig: false, disclaimer: [{ text: "", default: true }], policyURL: "" } },
	catalogV2: { schemaVersion: 1, title: "Default Catalog", scopes: { item: { targetEntity: "item", filters: [] }, event: { targetEntity: "event", filters: [] } },
		collections: [] }, useCatalogV2: true };
	const tags = (args.tags ?? ["arcgis-web-mcp"]).join(",");
	const { id, folderId } = await addItem(ctx, args.folder, { type: online ? "Hub Site Application" : "Site Application", title, snippet: args.summary ?? "",
		tags, url, typeKeywords: ["Hub Site", "hubSite", ...(online ? [] : [`hubsubdomain|${subdomain}`])].join(","),
		properties: { orgUrlKey: urlKey, defaultHostname: "", customHostname: "", clientId: "", subdomain: "", schemaVersion: 1.9 }, text: JSON.stringify(data) });

	const made: string[] = [id];
	let registered = false;
	try {
		if (online) {
			// the domain service registers the site as an application and answers with its client key
			const res = await ctx.hub!("POST", "/domains", { hostname, clientKey: "", orgId: self.id, orgTitle: self.name, orgKey: self.urlKey, siteId: id, siteTitle: title,
				sslOnly: true });
			const record = Array.isArray(res.body) ? res.body[0] : res.body;
			if (res.status >= 300 || !record?.clientKey) {
				throw new ArcGISError(`ArcGIS Hub did not register ${hostname} (HTTP ${res.status}): `
					+ `${record?.error?.detail ?? record?.error?.title ?? JSON.stringify(res.body ?? null).slice(0, 200)}`, "hub_error");
			}
			registered = true;
			values.clientId = record.clientKey;
		} else values.clientId = "arcgisonline";
		for (const p of builtPages) {
			// a page: its own item, tied to the site by an entry on each side
			const page = await ctx.request(`${base(ctx)}/content/users/${encodeURIComponent(ctx.props.username)}${folderId ? `/${folderId}` : ""}/addItem`, {
				type: online ? "Hub Page" : "Site Page", title: p.title, tags, typeKeywords: ["hubPage", `slug|${urlKey}|${p.slug}`].join(","),
				properties: { slug: p.slug, schemaVersion: 1.1, orgUrlKey: urlKey },
				text: JSON.stringify({ values: { layout: { sections: p.sections }, sites: [{ id, title }], updatedAt: now, updatedBy: ctx.props.username },
					view: { contacts: [], featuredContentIds: [], showMap: true } }) });
			if (!page.id) throw new ArcGISError(`The page '${p.title}' was not created.`, "arcgis_error");
			made.push(String(page.id));
			values.pages.push({ id: page.id, title: p.title, slug: p.slug });
			values.layout.header.component.settings.menuLinks.push({ id: page.id, type: online ? "Hub Page" : "Site Page", name: p.title, external: false, title: p.title });
		}
		await updateItem(ctx, id, { text: JSON.stringify(data) });
		const item = await ctx.request(`${base(ctx)}/content/items/${id}`);
		return { app: itemCard(item, ctx.props.portal), open: url, address: online ? hostname : subdomain,
			sections: builtSections.length, pages: values.pages, sharing: "private: share the site (and its pages and what they show) with portal_share to let people in",
			editor: "Teams, galleries of content, events and a custom domain are added in the Hub editor.",
			remove: "portal_item action=delete on the site releases its address together with the item." };
	} catch (e) {
		// nothing half-made is left: the address is released, then the items go
		await cleanup(ctx, async () => {
			if (registered) await ctx.hub!("DELETE", `/domains/?siteId=${id}`).catch(() => undefined);
			for (const item of [...made].reverse()) await deleteItem(ctx, item).catch(() => undefined);
		});
		throw e;
	}
}

// --- removing a site -------------------------------------------------------------------------------------------

/** Item types that are sites: ArcGIS Hub's, and ArcGIS Enterprise Sites'. */
export const SITE_TYPES = ["Hub Site Application", "Site Application"];

/** The web addresses registered for a site with the Hub domain service; a portal has no such service, so none. */
export async function siteAddresses(ctx: Ctx, siteId: string): Promise<string[]> {
	if (ctx.props.isPortal || !ctx.hub) return [];
	const res = await ctx.hub("GET", `/domains?siteId=${siteId}`);
	if (res.status === 404) return [];
	if (res.status >= 300 || !Array.isArray(res.body)) {
		throw new ArcGISError(`ArcGIS Hub could not be asked for the site's addresses (HTTP ${res.status}). Nothing was deleted.`, "hub_error");
	}
	return res.body.map((d: any) => String(d?.hostname ?? "")).filter(Boolean);
}

/**
 * Releases every address of a site, before its item is removed. Without this the item would go and the address stay
 * registered to a site that no longer exists, taken for good.
 */
export async function releaseSiteAddresses(ctx: Ctx, siteId: string): Promise<void> {
	const res = await ctx.hub!("DELETE", `/domains/?siteId=${siteId}`);
	if (res.status >= 300 && res.status !== 404) {
		const error = (Array.isArray(res.body) ? res.body[0] : res.body)?.error;
		throw new ArcGISError(`ArcGIS Hub did not release the site's address (HTTP ${res.status}${error?.detail ? `: ${error.detail}` : ""}). `
			+ "Nothing was deleted.", "hub_error");
	}
}

/** What action=templates says about a site's content. */
export const HUB_HELP = {
	sections: "options.sections = [{background #rrggbb, image (an https picture behind the section, darkened), text_color, and rows "
		+ "[[card, ...], ...] (cards side by side: a row is 12 columns wide, width 1-12 per card, the rest shared) or cards [card, ...] "
		+ "(one per row)}]. Up to 20. Without sections the site opens with its name and a placeholder to edit.",
	cards: "text {text: markdown or HTML} | image {url (https), alt, caption, link} | map {webmap_id (a web map or scene), title, height, "
		+ "legend} | app {item_id: a dashboard, Experience Builder app, StoryMap or other app item, height} | embed {url (https page), "
		+ "height} | stat {target (feature layer item), layer, statistic count | sum | avg | min | max, field, title, where, color} | "
		+ "search {placeholder} | spacer {height}. Heights are pixels.",
	pages: "options.pages = [{title, sections}] (up to 5): each becomes a page of the site, linked from its menu.",
	look: "colors = {header, header_text, background, text, link, button, button_text} (#rrggbb).",
	address: "options.subdomain = the first part of the address (default from the title): <subdomain>-<org>.hub.arcgis.com on ArcGIS "
		+ "Online, <portal>/apps/sites/#/<subdomain> on Enterprise. A taken one gets -1, -2... Deleting the site with portal_item "
		+ "action=delete releases the address.",
	example: '{"kind": "hub", "title": "Parks", "options": {"sections": [{"image": "https://.../hero.jpg", "cards": [{"type": "text", '
		+ '"text": "<h1>City parks</h1>"}]}, {"rows": [[{"type": "stat", "target": "<layer id>", "title": "Parks"}, {"type": "stat", '
		+ '"target": "<layer id>", "statistic": "sum", "field": "AREA_HA", "title": "Hectares"}]]}, {"cards": [{"type": "app", "item_id": '
		+ '"<dashboard id>", "height": 800}]}]}}',
};
