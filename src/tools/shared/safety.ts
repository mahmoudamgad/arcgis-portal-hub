/**
 * The rails every portal tool here follows: irreversible, bulk, public or credit-spending writes refuse with
 * code "confirm_required" and a preview until the call is repeated with confirm=true; every write is audited.
 */
import { type ArcGISProps, ArcGISError, redactSecrets } from "../../arcgis";

export class ConfirmRequired extends ArcGISError {
	constructor(action: string, readonly preview: unknown, readonly hint?: string) {
		super(`${action} needs confirm=true. Show the user the preview, ask, then call again with confirm=true.`,
			"confirm_required");
		this.name = "ConfirmRequired";
	}
}

export function requireConfirm(confirm: boolean | undefined, action: string, preview: unknown, hint?: string): void {
	// the preview is shown to the user and kept by the client, so it is scrubbed like an error: a POST to
	// generateToken must not put the password in it
	if (!confirm) throw new ConfirmRequired(action, redactSecrets(preview), hint);
}

/**
 * Where the audit lines go: the console by default (the Worker's logs), or the file sink the local server installs
 * when MCP_AUDIT_FILE is set. One line, one sink, so both record kinds land in the same place.
 */
export type AuditSink = (line: string) => void;
let sink: AuditSink | null = null;

/** Installs the deployment's sink; null puts the lines back on the console. */
export function setAuditSink(next: AuditSink | null): void {
	sink = next;
}

/** One record as one line: to the sink when there is one, otherwise to the console. */
function emit(record: object): void {
	const line = JSON.stringify(record);
	if (!sink) {
		console.log(line);
		return;
	}
	sink(line);
}

/**
 * One JSON line per write in the Worker's logs (Workers Logs / `wrangler tail`): who, what, which target, result.
 * Never tokens. The deployment's owner can read these, which the README states.
 */
export function audit(props: ArcGISProps, record: { tool: string; action: string; target: unknown; ok: boolean;
	details?: unknown }): void {
	emit({ audit: { time: new Date().toISOString(), user: props.username, portal: props.portal, ...record } });
}

/**
 * One JSON line per tool call, next to the audit lines: which tool and action, whether it worked, how long it took and
 * how many requests to ArcGIS it made. This is where the server's real latency is read from (Workers Logs /
 * `wrangler tail`). Never the arguments: they can hold the user's data.
 */
export function logCall(props: ArcGISProps, record: { tool: string; action: string | null; ok: boolean; code: string | null;
	duration_ms: number; requests: number; error?: string }): void {
	emit({ call: { time: new Date().toISOString(), user: props.username, portal: props.portal, ...record } });
}

export const MAX_EDITS = 5000; // feature edits per portal_layer_edit call
export const MAX_UPLOAD_CHARS = 5_000_000; // CSV / GeoJSON text accepted by portal_publish
export const MAX_DOWNLOAD_BYTES = MAX_UPLOAD_CHARS * 4; // a url download: UTF-8 takes at most 4 bytes a character
export const GEOCODE_CREDITS_EACH = 0.04; // ArcGIS Online: 40 credits per 1,000 geocoded rows
