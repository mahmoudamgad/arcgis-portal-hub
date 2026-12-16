/**
 * The audit is the record of every attempt, including the ones the MCP layer refuses before any tool handler runs:
 * a tool this deployment does not expose, and arguments that do not match a tool's schema. Both must leave a line
 * with the tool, the actor and the time, while tools/list stays exactly as it was.
 */
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO } from "../../src/pages";
import { registerTools } from "../../src/tools";
import { OPEN_POLICY } from "../../src/tools/policy";
import { setAuditSink } from "../../src/tools/shared/safety";
import { props } from "../helpers";

type Line = Record<string, any>;
const lines: Line[] = [];

async function connect() {
	const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
	registerTools(server, props, [], 50, { policy: OPEN_POLICY });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const waiting = new Map<number, (message: any) => void>();
	clientSide.onmessage = (message: any) => {
		if (message.id !== undefined && waiting.has(message.id)) waiting.get(message.id)!(message);
	};
	await clientSide.start();
	let id = 0;
	const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve) => {
		waiting.set(++id, resolve);
		void clientSide.send({ jsonrpc: "2.0", id, method, params });
	});
	await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
	await clientSide.send({ jsonrpc: "2.0", method: "notifications/initialized" });
	return { send, close: () => server.close() };
}

describe("audit of what the MCP layer refuses", () => {
	afterEach(() => {
		setAuditSink(null);
		lines.length = 0;
	});

	it("records a call to a tool this deployment does not expose, without exposing it", async () => {
		setAuditSink((line) => lines.push(JSON.parse(line)));
		const { send, close } = await connect();
		const listed = await send("tools/list");
		const answer = await send("tools/call", { name: "portal_does_not_exist", arguments: { action: "delete" } });
		await close();
		expect(answer.error).toBeTruthy();
		expect(listed.result.tools.map((t: any) => t.name)).not.toContain("portal_does_not_exist");
		const line = lines.find((l) => l.call?.tool === "portal_does_not_exist");
		expect(line).toBeTruthy();
		expect(line!.call.code).toBe("mcp_rejected");
		expect(line!.call.ok).toBe(false);
		expect(line!.call.user).toBe(props.username);
		expect(typeof line!.call.time).toBe("string");
		expect(line!.call.error).toMatch(/not found/i);
	});

	it("records a call whose arguments do not match the tool's schema, without the value it was given", async () => {
		setAuditSink((line) => lines.push(JSON.parse(line)));
		const { send, close } = await connect();
		// item_ids is required: a call without it is refused by the schema before the handler runs
		const answer = await send("tools/call", { name: "portal_share", arguments: { level: "org" } });
		await close();
		// the layer answers an invalid call with an isError result, not a protocol error, and the handler never ran
		expect(answer.result?.isError).toBe(true);
		expect(String(answer.result.content[0].text)).toMatch(/Input validation error/);
		const line = lines.find((l) => l.call?.tool === "portal_share");
		expect(line).toBeTruthy();
		expect(line!.call.code).toBe("invalid_arguments");
		expect(line!.call.user).toBe(props.username);
	});

	it("names the argument that was wrong and never the value it held", async () => {
		setAuditSink((line) => lines.push(JSON.parse(line)));
		const { send, close } = await connect();
		// a value in the wrong shape: zod carries the input it rejected, and the audit line must not
		await send("tools/call", { name: "portal_share", arguments: { item_ids: "SECRET-ARGUMENT-VALUE" } });
		await close();
		const line = lines.find((l) => l.call?.tool === "portal_share");
		expect(line).toBeTruthy();
		expect(JSON.stringify(line)).not.toContain("SECRET-ARGUMENT-VALUE");
		expect(line!.call.error).toMatch(/item_ids/);
	});
});
