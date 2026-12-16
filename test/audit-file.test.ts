/**
 * The audit trail on disk: one JSON line per call and per write, rotated so it cannot fill the disk, and the console
 * when the file cannot be written. An audit record is never dropped and never fails the call it describes.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditFileFromEnv, DEFAULT_AUDIT_MAX_BYTES, DEFAULT_AUDIT_MAX_FILES, fileAuditSink, rotate } from "../src/local/audit";
import { logCall, setAuditSink } from "../src/tools/shared/safety";
import { props } from "./helpers";

const dirs: string[] = [];
function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "arcgis-audit-"));
	dirs.push(dir);
	return dir;
}
const lines = (file: string) => readFileSync(file, "utf8").trimEnd().split("\n");

afterEach(() => {
	setAuditSink(null);
	vi.restoreAllMocks();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the audit file", () => {
	it("appends one JSON line per record, readable by its owner only", () => {
		const file = join(tmp(), "audit.log");
		const sink = fileAuditSink(file);
		sink(JSON.stringify({ call: { tool: "portal_search" } }));
		sink(JSON.stringify({ audit: { tool: "portal_share", ok: true } }));
		const written = lines(file);
		expect(written).toHaveLength(2);
		expect(JSON.parse(written[1])).toEqual({ audit: { tool: "portal_share", ok: true } });
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});

	it("rotates before it would pass the size limit, keeps the newest lines, and drops the oldest file", () => {
		const file = join(tmp(), "audit.log");
		const sink = fileAuditSink(file, { maxBytes: 200, maxFiles: 2 });
		for (let i = 0; i < 20; i++) sink(JSON.stringify({ call: { i, pad: "x".repeat(40) } }));
		expect(readdirSync(join(file, "..")).sort()).toEqual(["audit.log", "audit.log.1", "audit.log.2"]);
		// the newest record is in the live file, and no file is over the limit
		for (const name of ["audit.log", "audit.log.1", "audit.log.2"]) {
			expect(statSync(join(file, "..", name)).size).toBeLessThanOrEqual(200);
		}
		const newest = lines(file).at(-1)!;
		expect(JSON.parse(newest).call.i).toBe(19);
		// the oldest records are gone: 20 records at ~60 bytes cannot all survive 3 files of 200 bytes
		const kept = ["audit.log", "audit.log.1", "audit.log.2"].flatMap((n) => lines(join(file, "..", n)));
		expect(kept.length).toBeLessThan(20);
	});

	it("rotate() shifts the chain and drops what falls past maxFiles", () => {
		const file = join(tmp(), "audit.log");
		writeFileSync(file, "A\n");
		writeFileSync(`${file}.1`, "B\n");
		writeFileSync(`${file}.2`, "C\n");
		rotate(file, 2);
		expect(readFileSync(`${file}.1`, "utf8")).toBe("A\n");
		expect(readFileSync(`${file}.2`, "utf8")).toBe("B\n");
		expect(() => statSync(file)).toThrow(); // the live file was moved, not copied
	});

	it("a file it cannot write falls back to the console, says why once, and never throws", () => {
		const dir = tmp();
		const blocked = join(dir, "not-a-file"); // a directory: appending to it fails
		mkdirSync(blocked);
		const warn = vi.fn();
		const logged = vi.spyOn(console, "log").mockImplementation(() => {});
		const sink = fileAuditSink(blocked, { warn });
		expect(() => sink(JSON.stringify({ call: { tool: "portal_whoami" } }))).not.toThrow();
		expect(() => sink(JSON.stringify({ call: { tool: "portal_search" } }))).not.toThrow();
		expect(logged).toHaveBeenCalledTimes(2); // both records still reached the console
		expect(warn).toHaveBeenCalledTimes(1); // and the reason was said once, not per call
		expect(String(warn.mock.calls[0][0])).toContain("cannot write");
	});

	it("logCall and audit go to the installed sink, and back to the console when it is removed", () => {
		const file = join(tmp(), "audit.log");
		const logged = vi.spyOn(console, "log").mockImplementation(() => {});
		setAuditSink(fileAuditSink(file));
		logCall(props, { tool: "portal_search", action: null, ok: true, code: null, duration_ms: 3, requests: 1 });
		expect(logged).not.toHaveBeenCalled();
		const record = JSON.parse(lines(file)[0]);
		expect(record.call).toMatchObject({ user: "jdoe_gis", portal: "https://www.arcgis.com", tool: "portal_search", ok: true });
		// the token is never in the line
		expect(readFileSync(file, "utf8")).not.toContain("ACCESS-TOKEN-XYZ");
		setAuditSink(null);
		logCall(props, { tool: "portal_whoami", action: null, ok: true, code: null, duration_ms: 1, requests: 1 });
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it("reads its switches from the environment, with the documented defaults", () => {
		expect(auditFileFromEnv({})).toEqual({ file: undefined, maxBytes: DEFAULT_AUDIT_MAX_BYTES, maxFiles: DEFAULT_AUDIT_MAX_FILES });
		expect(auditFileFromEnv({ MCP_AUDIT_FILE: " /var/log/arcgis.log ", MCP_AUDIT_MAX_BYTES: "2048", MCP_AUDIT_MAX_FILES: "2" }))
			.toEqual({ file: "/var/log/arcgis.log", maxBytes: 2048, maxFiles: 2 });
		// nonsense falls back to the defaults instead of turning the audit off or rotating on every line
		expect(auditFileFromEnv({ MCP_AUDIT_FILE: "x", MCP_AUDIT_MAX_BYTES: "-1", MCP_AUDIT_MAX_FILES: "abc" }))
			.toEqual({ file: "x", maxBytes: DEFAULT_AUDIT_MAX_BYTES, maxFiles: DEFAULT_AUDIT_MAX_FILES });
		expect(auditFileFromEnv({ MCP_AUDIT_MAX_FILES: "0" }).maxFiles).toBe(0); // 0 is allowed: keep no rotated file
	});
});
