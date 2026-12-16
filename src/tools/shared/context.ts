/**
 * What every tool handler receives: the signed-in user's props and the ways to call ArcGIS with their token.
 * Tests pass a fake context, so no network or ArcGIS SDK is needed.
 */
import { type ArcGISProps, ArcGISError, arcgisGet, arcgisRequest, arcgisUpload, hostAllowed, hubApi, sharingUrl, type UploadFile } from "../../arcgis";
import { refuseHost, TrustedHosts } from "./hosts";
import { OPEN_POLICY, type ToolPolicy } from "../policy";

/** Cloudflare's limit on the requests one Worker call may make, on the free plan. */
export const DEFAULT_MAX_SUBREQUESTS = 50;

/**
 * Counts the requests one tool call makes, so a call that would pass Cloudflare's limit stops with a clear error
 * instead of being cut off midway. The last `reserve` requests are kept for cleanup (deleting a half-made item).
 */
export class Budget {
	used = 0;
	private cleaning = 0;

	constructor(readonly limit: number, readonly reserve = 3) {}

	/** Requests still available for normal work. */
	left(): number {
		return Math.max(0, this.limit - this.reserve - this.used);
	}

	take(): void {
		if (this.used >= this.limit - (this.cleaning ? 0 : this.reserve)) {
			throw new ArcGISError(`This call reached ${this.limit} requests to ArcGIS, the most one call may make here; `
				+ "what ran before this point was kept. Split the work: fewer calls per portal_batch, or a smaller job.",
				"subrequest_limit");
		}
		this.used++;
	}

	/** Runs cleanup with the reserve available. */
	async cleanup<T>(steps: () => Promise<T>): Promise<T> {
		this.cleaning++;
		try {
			return await steps();
		} finally {
			this.cleaning--;
		}
	}
}

/** Cleanup steps get the budget's reserve (tests' contexts have no budget). */
export function cleanup<T>(ctx: Ctx, steps: () => Promise<T>): Promise<T> {
	return ctx.budget ? ctx.budget.cleanup(steps) : steps();
}

export type Call = (url: string, params?: Record<string, unknown>) => Promise<any>;
export type Upload = (url: string, params: Record<string, unknown>, file: UploadFile) => Promise<any>;

export type Ctx = {
	props: ArcGISProps;
	request: Call; // POST, token in the body
	get?: Call; // GET, token in a header (portal_rest); falls back to request
	upload?: Upload; // multipart addItem (portal_publish)
	extraHosts?: string[];
	wait?: (ms: number) => Promise<void>; // job polling (tests pass a no-op)
	publicGet?: Call; // GET of public JSON WITHOUT the token (Esri's app templates and version files)
	publicUpload?: Upload; // multipart POST WITHOUT the token (Survey123's XLSForm converter)
	publicPost?: Call; // form POST WITHOUT the token (Survey123's XForm-to-webform converter)
	/** The ArcGIS Hub API (JSON, token in a header), on ArcGIS Online only: path under /api/v3, e.g. "/domains". */
	hub?: (method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => Promise<{ status: number; body: any }>;
	budget?: Budget; // every request above takes one
	progress?: (message: string, done?: number, total?: number) => void; // tells the client a long job is still going
	/**
	 * The hosts this call may send the token to: the portal, the owning system and federated servers the portal reports,
	 * plus any item's own service host that was read from this portal. A fixed host list refuses a federated portal's
	 * own hosting server, which is where its hosted layers live.
	 */
	hosts: TrustedHosts;
	/** What this deployment exposes (read-only, allowlist); OPEN_POLICY when nothing restricts it. */
	policy: ToolPolicy;
	/** Remembers one more host for this session (an item's service URL, a helper service the portal names). */
	trust: (url: string | null | undefined) => void;
	/** Throws host_not_allowed unless the URL may receive the token; asks the portal what it owns before refusing. */
	ensureAllowed: (url: string) => Promise<void>;
};

/** How long a refused request waits before its one retry. */
export const RETRY_DELAY_MS = 1500;

/**
 * Reads that are asked for again and again inside one call (an item, a service, a layer, the org) are fetched once:
 * item -> service -> layer is resolved by every layer tool, and inside portal_batch each step would repeat it and pay
 * for it from the shared budget. Only requests without parameters to these URLs are remembered.
 */
const MEMO_URL = /\/content\/items\/[0-9a-f]{32}$|\/(?:FeatureServer|MapServer)(?:\/\d+)?$|\/portals\/self$/i;
/**
 * Operations that change nothing. Any OTHER request may be a write, so it empties the memo: what is read after a
 * write is always fresh (publish -> add a field -> map it must see the new field). Job status is left out on purpose:
 * a finished job changes its item.
 */
const READ_OPS = new Set(["query", "search", "queryrelatedrecords", "queryattachments", "groups", "dependencies",
	"listdependentsto", "isservicenameavailable", "data", "self", "attachments", "findaddresscandidates", "reversegeocode",
	"generaterenderer", "project", "buffer", "areasandlengths", "lengths", "distance"]);

function lastSegment(url: string): string {
	return url.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop()!.toLowerCase();
}

/** ArcGIS Online's Hub; an Enterprise portal has no Hub API (its sites need none). */
export const HUB_API = "https://hub.arcgis.com/api/v3";

export type CtxOptions = {
	wait?: (ms: number) => Promise<void>;
	progress?: Ctx["progress"];
	/**
	 * Signs in, or renews the token, before every request this context sends. The local server passes the token
	 * manager's ensureFresh, so a tool call made after a failed start-up (or after the token expired) signs in by
	 * itself instead of sending an empty or stale token - the same lazy (re)auth portal_rest always got.
	 */
	auth?: () => Promise<void>;
	/** What this deployment exposes: the read-only switch and the allowlist, read by the tools that can reach a write. */
	policy?: ToolPolicy;
};

/** A context for ONE tool call: its own request budget, and its own memo of repeated reads. */
export function makeCtx(props: ArcGISProps, extraHosts: string[] = [], maxSubrequests = DEFAULT_MAX_SUBREQUESTS,
	options: CtxOptions = {}): Ctx {
	const budget = new Budget(maxSubrequests);
	const wait = options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const memo = new Map<string, Promise<any>>();
	const ensureAuth = options.auth ?? (async () => undefined);

	/**
	 * One request, retried once when ArcGIS refused it without doing it: 429 (rate limited) for anything, 503 only for
	 * a GET, which cannot have changed anything. The retry is a second request and takes from the budget like any other.
	 */
	const send = async <T>(isGet: boolean, call: () => Promise<T>): Promise<T> => {
		await ensureAuth(); // the token is current before the request is built, so the first attempt already carries it
		budget.take();
		try {
			return await call();
		} catch (e) {
			const refused = e instanceof ArcGISError && (e.code === "rate_limited" || (isGet && e.status === 503));
			if (!refused || budget.left() < 1) throw e;
			await wait(RETRY_DELAY_MS);
			budget.take();
			return call();
		}
	};

	/**
	 * What the portal itself says belongs to it: the owning system's host and its federated servers. Asked once per
	 * context, and only when a request is about to be refused, so the ordinary path pays nothing for it.
	 */
	const hosts = new TrustedHosts(props.portal, extraHosts, props.trustedHosts ?? [], !props.isPortal,
		props.allowHttp === true);
	let askedPortal = false;
	const learnPortalHosts = async (): Promise<void> => {
		if (askedPortal) return;
		askedPortal = true;
		try {
			const info = await request(`${sharingUrl(props.portal)}/info`);
			hosts.add(info?.authInfo?.owningSystemUrl);
		} catch { /* no /info: the federated server list below is the other half of the answer */ }
		try {
			const servers = await request(`${sharingUrl(props.portal)}/portals/self/servers`);
			for (const server of servers?.servers ?? []) hosts.add(server?.serverUrl ?? server?.url ?? server?.name);
		} catch { /* no server list: ArcGIS Online, or an account that may not read it */ }
		props.trustedHosts = hosts.list(); // the local server keeps one props object, so the next call starts ahead
	};

	const trust = (url: string | null | undefined): void => {
		if (hosts.add(url)) props.trustedHosts = hosts.list();
	};

	const ensureAllowed = async (url: string): Promise<void> => {
		if (hosts.allows(url)) return;
		await learnPortalHosts();
		if (hosts.allows(url)) return;
		throw refuseHost(url, hosts.list(), props.portal);
	};

	/**
	 * The token travels only to a host that is explicitly trusted (the portal, its owning system, its federated servers,
	 * or an extra host). A host admitted by the ArcGIS Online wildcard is reached without the token instead.
	 */
	const withToken = async <T>(url: string, call: () => Promise<T>): Promise<T> => {
		if (hosts.allowsToken(url)) return call();
		await ensureAllowed(url); // refuses a host that is not allowed at all, with the list of the trusted ones
		throw new ArcGISError(`The token is not sent to ${new URL(url).hostname}: this is an Enterprise portal, and the `
			+ "token goes only to the hosts the portal itself names (its owning system and the federated servers in "
			+ "portals/self/servers) or to a host in ARCGIS_EXTRA_HOSTS. Add the host there if it is part of your "
			+ "deployment, or call the endpoint without a token if it is public. (On ArcGIS Online this never comes up: "
			+ "services*.arcgis.com is the organization's own service host there.)", "token_not_allowed");
	};

	const request: Call = async (url, params = {}) => {
		const plain = url.replace(/\/+$/, "");
		if (MEMO_URL.test(plain) && !Object.keys(params).length) {
			let hit = memo.get(plain);
			if (!hit) {
				hit = send(false, () => withToken(url, () => arcgisRequest(url, params, props.accessToken)));
				memo.set(plain, hit);
				hit.catch(() => (memo.get(plain) === hit ? memo.delete(plain) : false)); // a failure is not remembered
			}
			return structuredClone(await hit); // each caller gets its own copy: handlers change what they read
		}
		if (!READ_OPS.has(lastSegment(plain))) memo.clear();
		return send(false, () => withToken(url, () => arcgisRequest(url, params, props.accessToken)));
	};

	return {
		props,
		extraHosts,
		budget,
		policy: options.policy ?? OPEN_POLICY,
		wait: options.wait,
		progress: options.progress,
		hosts,
		trust,
		ensureAllowed,
		request,
		get: (url, params = {}) => send(true, () => withToken(url, () => arcgisGet(url, params, props.accessToken))),
		upload: (url, params, file) => (memo.clear(), send(false, () => withToken(url, () => arcgisUpload(url, params, file, props.accessToken)))),
		publicGet: (url, params = {}) => send(true, () => arcgisGet(url, params, null)),
		publicUpload: (url, params, file) => send(false, () => arcgisUpload(url, params, file, null)),
		publicPost: (url, params = {}) => send(false, () => arcgisRequest(url, params, null)),
		// the token goes to hub.arcgis.com only for an ArcGIS Online account, the one case the allowlist admits it
		...(!props.isPortal && hostAllowed(HUB_API, props.portal, extraHosts) ? { hub: (method, path, body) => {
			if (method !== "GET") memo.clear(); // registering a site's address changes its item
			budget.take();
			return hubApi(`${HUB_API}${path}`, method, body, props.accessToken);
		} } satisfies Pick<Ctx, "hub"> : {}),
	};
}
