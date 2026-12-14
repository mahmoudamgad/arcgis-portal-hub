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

/** The hostname of an https URL (or of a bare host), lowercased; null for anything else. */
export function hostOf(url: string | null | undefined): string | null {
	if (!url) return null;
	const text = String(url).trim();
	if (!text) return null;
	try {
		const parsed = new URL(text);
		return parsed.protocol === "https:" ? parsed.hostname.toLowerCase() : null;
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

	constructor(private readonly portal: string, private readonly extraHosts: string[] = [], seed: string[] = []) {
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

	/** True when this URL may receive the token: https, and the portal's host, an extra host, or a learned one. */
	allows(url: string): boolean {
		return hostAllowed(url, this.portal, [...this.extraHosts, ...this.learned]);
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
	return new ArcGISError(
		`Refusing to send your token to ${asked}: it is not ${portalHost(portal)} or one of the portal's services. `
		+ `Trusted in this session: ${known.join(", ")}. If ${asked} really is part of this portal (a hosting or federated `
		+ "server), add it with ARCGIS_EXTRA_HOSTS (comma-separated) - the server also learns the owning system and the "
		+ "federated servers the portal reports by itself.",
		"host_not_allowed");
}
