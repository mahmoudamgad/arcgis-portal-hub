/**
 * ArcGIS Server administration and geoprocessing share the same two problems: which URLs to call, and whose token goes
 * with them. A federated server accepts the portal token (the user is signed in to the portal, and the server trusts it);
 * a standalone server has no portal account, so it needs the token it issues itself. The two are modelled explicitly -
 * `mode` says which one this call is - because guessing would send the wrong credential to the wrong host.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "./context";

/** Where a server's REST and admin endpoints live, from the server root or from any URL inside it. */
export function serverRoots(input: string): { root: string; rest: string; admin: string } {
	const text = String(input ?? "").trim();
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		throw new ArcGISError("server must be a URL such as https://gis.example.com/server or https://host/arcgis.", "bad_argument");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new ArcGISError("server must be an http(s) URL.", "bad_argument");
	}
	// .../rest/services/... -> the server root before /rest; a bare host keeps its own path (/arcgis, /server)
	const path = url.pathname.replace(/\/+$/, "");
	const cut = path.search(/\/rest(\/|$)/i);
	const base = cut >= 0 ? path.slice(0, cut) : path;
	const root = `${url.origin}${base}`;
	return { root, rest: `${root}/rest/services`, admin: `${root}/rest/admin/services` };
}

/** `folder/name/Type` or `name/Type`: the service path an admin or REST endpoint takes, checked before it is used. */
export function servicePath(service: string | undefined): string {
	const text = String(service ?? "").trim().replace(/^\/+|\/+$/g, "");
	if (!text) throw new ArcGISError("service is required, e.g. 'Parcels/MapServer' or 'Hosted/Parcels/MapServer'.", "bad_argument");
	if (text.includes("..") || /[?#]/.test(text)) throw new ArcGISError("service must be a path such as Parcels/MapServer.", "bad_argument");
	const parts = text.split("/");
	if (parts.length < 2 || parts.length > 3) {
		throw new ArcGISError("service is 'name/Type' or 'folder/name/Type', e.g. Parcels/MapServer.", "bad_argument");
	}
	const type = parts[parts.length - 1];
	if (!/^[A-Za-z]+Server$/.test(type)) {
		throw new ArcGISError(`'${type}' is not a service type: it ends the path, e.g. Parcels/MapServer or Roads/GeocodeServer.`, "bad_argument");
	}
	return parts.join("/");
}

/** Who signs a server call: the signed-in portal user (a federated server) or the server's own token (standalone). */
export type ServerAuth = { mode: "portal" } | { mode: "standalone"; token: string };

export function serverAuth(mode: string | undefined, serverToken: string | undefined): ServerAuth {
	const wanted = (mode ?? "portal").toLowerCase();
	if (wanted === "portal") {
		if (serverToken) {
			throw new ArcGISError("server_token is for mode=standalone; with mode=portal the call uses your portal sign-in.", "bad_argument");
		}
		return { mode: "portal" };
	}
	if (wanted !== "standalone") throw new ArcGISError("mode must be portal | standalone.", "bad_argument");
	if (!serverToken) {
		throw new ArcGISError("mode=standalone needs server_token: the token the server issues for itself "
			+ "(POST <server>/rest/admin/generateToken with an administrator account). A standalone server is not part of "
			+ "the portal, so the portal's token is not what it accepts.", "bad_argument");
	}
	return { mode: "standalone", token: serverToken };
}

/**
 * One server call. The host is checked against the same allowlist every other call uses (the portal's own host, a
 * federated server the portal names, or ARCGIS_EXTRA_HOSTS), and the portal token is only attached by the context where
 * that allowlist permits it; a standalone token is sent in the parameters, to the host the caller named.
 */
export async function callServer(ctx: Ctx, auth: ServerAuth, url: string,
	params: Record<string, unknown> = {}, method: "GET" | "POST" = "GET"): Promise<any> {
	await ctx.ensureAllowed(url);
	const query = { ...params, f: "json" };
	if (auth.mode === "standalone") {
		const withToken = { ...query, token: auth.token };
		const send = method === "GET" ? (ctx.publicGet ?? ctx.request) : (ctx.publicPost ?? ctx.request);
		return send(url, withToken);
	}
	const send = method === "GET" ? (ctx.get ?? ctx.request) : ctx.request;
	return send(url, query);
}
