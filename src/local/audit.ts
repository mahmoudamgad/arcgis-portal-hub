/**
 * The audit trail on disk, for a server run by an operator who has to answer "who did what" later: one JSON line per
 * tool call and per write, appended to a file that rotates, so it cannot fill the disk. When the file cannot be
 * written the line still reaches the console, and the reason is said once: an audit record is never dropped and never
 * allowed to fail the call it describes.
 */
import { appendFileSync, existsSync, renameSync, rmSync, statSync } from "node:fs";

export type AuditSink = (line: string) => void;

export type AuditFileOptions = {
	/** Rotate when the file would grow past this; a line larger than it is still written whole. */
	maxBytes?: number;
	/** How many rotated files to keep (audit.log.1 .. audit.log.N); the oldest is deleted. */
	maxFiles?: number;
	/** Where the "cannot write" warning goes; tests capture it. */
	warn?: (message: string) => void;
};

export const DEFAULT_AUDIT_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_AUDIT_MAX_FILES = 5;

/**
 * Moves audit.log to audit.log.1 (shifting .1 -> .2 ...) and drops what falls past maxFiles. Exported because the
 * shift is the part that loses data when it is wrong, and it is worth testing on its own.
 */
export function rotate(file: string, maxFiles: number): void {
	if (maxFiles < 1) {
		rmSync(file, { force: true });
		return;
	}
	rmSync(`${file}.${maxFiles}`, { force: true });
	for (let i = maxFiles - 1; i >= 1; i--) {
		if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
	}
	renameSync(file, `${file}.1`);
}

/**
 * A sink that appends each line to `file`, rotating it first when the next line would take it past maxBytes. Written
 * synchronously on purpose: the record is on disk before the response leaves, which is the whole point of an audit.
 */
export function fileAuditSink(file: string, options: AuditFileOptions = {}): AuditSink {
	const maxBytes = options.maxBytes && options.maxBytes > 0 ? options.maxBytes : DEFAULT_AUDIT_MAX_BYTES;
	const maxFiles = options.maxFiles !== undefined && options.maxFiles >= 0 ? options.maxFiles : DEFAULT_AUDIT_MAX_FILES;
	const warn = options.warn ?? ((message: string) => console.error(message));
	let warned = false;
	return (line: string) => {
		try {
			const size = existsSync(file) ? statSync(file).size : 0;
			const bytes = Buffer.byteLength(line, "utf8") + 1;
			// rotate when this line would push the file past its limit, but never refuse to write the line itself
			if (size > 0 && size + bytes > maxBytes) rotate(file, maxFiles);
			appendFileSync(file, `${line}\n`, { mode: 0o600 });
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			if (!warned) {
				warned = true;
				warn(`audit: cannot write ${file} (${reason}); the audit lines go to the console instead.`);
			}
			console.log(line);
		}
	};
}

/** The switches that turn the file sink on, read from the environment by the local server. */
export function auditFileFromEnv(env: Record<string, string | undefined>): { file?: string; maxBytes: number;
	maxFiles: number } {
	const file = String(env.MCP_AUDIT_FILE ?? "").trim() || undefined;
	const bytes = Number(env.MCP_AUDIT_MAX_BYTES);
	const files = Number(env.MCP_AUDIT_MAX_FILES);
	return {
		file,
		maxBytes: Number.isFinite(bytes) && bytes > 0 ? Math.trunc(bytes) : DEFAULT_AUDIT_MAX_BYTES,
		maxFiles: Number.isInteger(files) && files >= 0 ? files : DEFAULT_AUDIT_MAX_FILES,
	};
}
