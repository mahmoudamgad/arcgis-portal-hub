/**
 * Which hosts may receive the user's token.
 *
 * The portal's own host always may, and so does anything the portal itself names as part of it: the owning system's
 * host (`authInfo.owningSystemUrl` in `/sharing/rest/info`) and the federated servers in `/portals/self/servers`. A
 * federated Enterprise portal serves its hosted layers from a hosting server that is often a different host from the
 * portal URL the user configured, so a fixed list refuses the very services the portal hands out.
 *
 * Everything else is still refused, and the refusal says which host was asked for and which ones are trusted.
 */
import { ArcGISError, hostAllowed } from "../../arcgis";

/**
 * The hostname of an http or https URL (or of a bare host), lowercased; null for anything else. The scheme is not
 * decided here: whether plain http may be used is hostAllowed's call, so a lab portal's own http URLs are still
 * recognized as hosts.
 */
export function hostOf(url: string | null | undefined): string | null {
	if (!url) return null;
	const text = String(url).trim();
	if (!text) return null;
	try {
		const parsed = new URL(text);
		const scheme = parsed.protocol === "https:" || parsed.protocol === "http:";
		return scheme ? parsed.hostname.toLowerCase() : null;
	} catch {
		return /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(text) ? text.toLowerCase() : null;
	}
}

function portalHost(portal: string): string {
	try {
		return new URL(portal).hostname.toLowerCase();
	} catch {
		return portal;
	}
}

export class TrustedHosts {
	private readonly learned = new Set<string>();

	constructor(private readonly portal: string, private readonly extraHosts: string[] = [], seed: string[] = [],
		/** ArcGIS Online: every organization's hosted services live on services*.arcgis.com, which is its own host. */
		private readonly arcgisOnline = false,
		/** ARCGIS_ALLOW_HTTP=1: the portal is a lab/intranet portal on plain http, so http reaches the allowed hosts. */
		private readonly allowHttp = false) {
		for (const host of seed) {
			const clean = hostOf(host) ?? (/^[a-z0-9.-]+$/i.test(host) ? host.toLowerCase() : null);
			if (clean) this.learned.add(clean);
		}
	}

	/** Trusts the host of `url` (or a bare host). True when that added something new. */
	add(url: string | null | undefined): boolean {
		const host = hostOf(url) ?? (url && /^[a-z0-9][a-z0-9.-]*$/i.test(String(url).trim()) ? String(url).trim().toLowerCase() : null);
		if (!host || this.learned.has(host)) return false;
		this.learned.add(host);
		return true;
	}

	/** True when this URL may receive the token: the portal's host, an extra host, or a learned one (https, or http
	 *  when the operator allowed plain http for a lab portal). */
	allows(url: string): boolean {
		return hostAllowed(url, this.portal, [...this.extraHosts, ...this.learned], { allowHttp: this.allowHttp });
	}

	/**
	 * True when this URL may receive the token *explicitly*: the portal's own host, an extra host, or a host the portal
	 * named (owning system, federated servers).
	 *
	 * ArcGIS Online is the exception, and it is a platform fact rather than a loophole: on that platform every
	 * organization's hosted services live on `services*.arcgis.com`, so that host IS the org's own service host and
	 * every ArcGIS Online client sends its token there by design. On an Enterprise portal the wildcard covers every
	 * other organization's hosted services too, and the org's own servers are discoverable from
	 * `portals/self/servers` - so there the token goes only where the portal itself points.
	 */
	allowsToken(url: string): boolean {
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return false;
		}
		const https = parsed.protocol === "https:";
		if (!https && !(parsed.protocol === "http:" && this.allowHttp)) return false;
		const host = parsed.hostname.toLowerCase();
		const portalHost = (() => {
			try {
				return new URL(this.portal).hostname.toLowerCase();
			} catch {
				return "";
			}
		})();
		if (host === portalHost) return true;
		if (https && this.arcgisOnline && (host === "arcgis.com" || host.endsWith(".arcgis.com"))) return true;
		if (this.extraHosts.map((h) => h.toLowerCase()).includes(host)) return true;
		return this.learned.has(host);
	}

	/** Every host learned so far (the portal's own host is not in here: it is always allowed). */
	list(): string[] {
		return [...this.learned].sort();
	}
}

/** The refusal: which host was asked for, and which ones this session may send the token to. */
export function refuseHost(url: string, trusted: string[], portal: string): ArcGISError {
	const asked = hostOf(url) ?? "that host";
	const known = [portalHost(portal), ...trusted];
	const plainHttp = /^http:/i.test(String(url));
	return new ArcGISError(
		`Refusing to send your token to ${asked}: it is not ${portalHost(portal)} or one of the portal's services. `
		+ `Trusted in this session: ${known.join(", ")}. If ${asked} really is part of this portal (a hosting or federated `
		+ "server), add it with ARCGIS_EXTRA_HOSTS (comma-separated) - the server also learns the owning system and the "
		+ "federated servers the portal reports by itself."
		+ (plainHttp ? " This URL is plain http: http is accepted only for a host on that list, and only when the portal "
			+ "itself is on http with ARCGIS_ALLOW_HTTP=1." : ""),
		"host_not_allowed");
}
