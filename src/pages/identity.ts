/** Who runs this server and how it introduces itself to every MCP client on connect. */

export const VERSION = "0.10.0";

/**
 * `photo` is a data:image or https URL shown in the badge's circle; without one, the initials are.
 * `email` and `whatsapp` (international format, e.g. "+20 122 524 6488") are shown on the contact page only.
 */
export type Author = { name: string; url: string | null; title?: string; photo?: string; email?: string; whatsapp?: string };

/**
 * Self-hosted copy: this is your deployment. Put your own name/organization, site and (optionally) email or WhatsApp
 * here if you want the badge, the contact page and the MCP server info to show them. Left as it is, the pages show
 * the name below and no contact details.
 */
export const AUTHOR = {
	name: "ArcGIS Portal MCP",
	title: "Self-hosted on Cloudflare Workers",
	url: null,
} satisfies Author;

/** serverInfo in the MCP initialize result: what a client can show about this server. */
export const MCP_SERVER_INFO = {
	name: "ArcGIS Web MCP",
	title: "ArcGIS Web MCP",
	version: VERSION,
	description: "ArcGIS Online and ArcGIS Enterprise tools; every user signs in with their own ArcGIS account.",
	websiteUrl: AUTHOR.url ?? undefined,
};

/** Instructions in the MCP initialize result; clients pass them to the model. */
export const MCP_INSTRUCTIONS = [
	"Every tool acts as the signed-in ArcGIS user, with that user's permissions.",
	"Continue with item ids from results, not titles: titles are not unique.",
	'A result with code "confirm_required" changed nothing: show the user its preview and call again with confirm=true '
		+ "only after they agree.",
	"For multi-step workflows, portal_batch runs several calls in one request.",
	"portal_app builds apps (Instant Apps, Dashboards, Experience Builder, StoryMaps, Survey123, Field Maps) from web maps "
		+ "and layers; write Arcade with portal_arcade, which checks it before saving.",
].join(" ");
