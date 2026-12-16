/**
 * What a deployment exposes, decided by the operator and not by the model: a read-only switch and a tool allowlist.
 * The per-tool annotations say what a tool CAN do; this says what this deployment lets it do. Both are enforced in
 * three places on purpose - the list the client sees, the wrapper every call goes through, and the tools that can
 * reach a write without being one (portal_rest with a POST, portal_batch reaching another tool) - because a hidden
 * tool that can still be called is not hidden.
 *
 * Read-only is per ACTION, not per tool: a deployment that could not open an item or list a folder would not be
 * read-only, it would be broken. A tool that both reads and writes declares its read actions, and in read-only mode it
 * is listed with just those actions and refuses the rest - so reading stays whole and writing is impossible.
 */
import { z } from "zod";
import { ArcGISError } from "../arcgis";
import type { ToolSpec } from "./shared/mcp";

export type ToolPolicy = {
	/** Every call that can change data is refused; only read actions run. */
	readOnly: boolean;
	/** Only these tools are exposed; null means every tool the annotations allow. */
	allow: string[] | null;
};

export const OPEN_POLICY: ToolPolicy = { readOnly: false, allow: null };

/** Reads the switches from an environment: MCP_READ_ONLY=1 and MCP_TOOLS=a,b,c. */
export function policyFromEnv(env: Record<string, string | undefined>): ToolPolicy {
	const readOnly = ["1", "true", "yes", "on"].includes(String(env.MCP_READ_ONLY ?? "").trim().toLowerCase());
	const list = String(env.MCP_TOOLS ?? "").split(",").map((t) => t.trim()).filter(Boolean);
	return { readOnly, allow: list.length ? list : null };
}

/** True when a tool cannot change anything: the annotation the MCP client already reads. */
export function isReadOnly(tool: ToolSpec): boolean {
	return tool.annotations.readOnlyHint === true;
}

/**
 * The tools that can reach a write without being one, so they stay listed in read-only mode and refuse the write
 * inside their own handler: portal_rest (a POST) and portal_batch (a call to a tool, or an action, that writes).
 */
export const DUAL_USE = new Set(["portal_rest", "portal_batch"]);

/** The action this call runs: the one it names, or the tool's documented default. */
export function effectiveAction(tool: ToolSpec, args: any): string | undefined {
	const named = args?.action;
	return typeof named === "string" ? named : tool.defaultAction;
}

/** True when this call cannot change anything: a read tool, or a read action of a mixed tool. */
export function isReadCall(tool: ToolSpec, args: any): boolean {
	if (isReadOnly(tool)) return true;
	if (DUAL_USE.has(tool.name)) return true; // its handler refuses the write half itself
	if (!tool.readActions?.length) return false;
	const action = effectiveAction(tool, args);
	if (!action || !tool.readActions.includes(action)) return false;
	return !(tool.writesAnyway?.(args) ?? false);
}

/** True when this deployment lists the tool at all (which says nothing about the action it is called with). */
export function isExposed(tool: ToolSpec, policy: ToolPolicy): boolean {
	if (policy.allow && !policy.allow.includes(tool.name)) return false;
	if (!policy.readOnly) return true;
	return isReadOnly(tool) || DUAL_USE.has(tool.name) || Boolean(tool.readActions?.length);
}

/** The tools this deployment lists. */
export function exposedTools(tools: ToolSpec[], policy: ToolPolicy): ToolSpec[] {
	return tools.filter((t) => isExposed(t, policy));
}

/**
 * The annotations a client should see: in read-only mode a tool that can only read here advertises exactly that - it
 * is the truth for this deployment, and it stops a client from asking for a confirmation that cannot happen.
 */
export function visibleAnnotations(tool: ToolSpec, policy: ToolPolicy): ToolSpec["annotations"] {
	if (policy.readOnly && !isReadOnly(tool)) {
		return { readOnlyHint: true, destructiveHint: false, openWorldHint: tool.annotations.openWorldHint ?? true };
	}
	return tool.annotations;
}

/**
 * The action field of a schema, told which actions this deployment runs. The enum keeps every value the tool has: a
 * call with a write action must reach the guard and be refused with code "read_only", not be turned away earlier by
 * input validation, so the refusal reads the same wherever it comes from. The field's own description carries the
 * read-only note, which is where a model looks before choosing an action.
 */
function readOnlySchema(tool: ToolSpec, actions: string[]): z.ZodObject<any> {
	const field: any = (tool.schema.shape as any)?.action;
	if (!field) return tool.schema;
	const inner: any = field.isOptional?.() ? field.unwrap() : field;
	if (!Array.isArray(inner?.options)) return tool.schema;
	const note = `Read-only deployment (MCP_READ_ONLY=1): only ${actions.join(", ")} run here.`;
	const described: any = z.enum(inner.options).describe([inner.description, note].filter(Boolean).join(" "));
	return tool.schema.extend({ action: field.isOptional?.() ? described.optional() : described });
}

/**
 * What the client sees for a tool in this deployment: in read-only mode a mixed tool says which of its actions run,
 * both in its description and on its action field, so the model knows what it can do instead of learning by failing.
 */
export function visibleTool(tool: ToolSpec, policy: ToolPolicy): { description: string; schema: z.ZodObject<any> } {
	if (!policy.readOnly || isReadOnly(tool) || !tool.readActions?.length) {
		return { description: tool.description, schema: tool.schema };
	}
	return {
		description: `${tool.description} Read-only deployment (MCP_READ_ONLY=1): only these actions run here - `
			+ `${tool.readActions.join(", ")}; any other action is refused.`,
		schema: readOnlySchema(tool, tool.readActions),
	};
}

/** The refusal every layer shares, so the message is the same wherever a hidden call is caught. */
export function refuseHidden(tool: string, policy: ToolPolicy, allowed?: string[]): never {
	if (policy.allow && !policy.allow.includes(tool)) {
		throw new ArcGISError(`${tool} is not exposed by this deployment: MCP_TOOLS lists `
			+ `${policy.allow.join(", ")}. Nothing was sent.`, "tool_not_allowed");
	}
	throw new ArcGISError(`${tool} can change data, and this deployment runs read-only (MCP_READ_ONLY=1). Nothing was `
		+ "sent." + (allowed?.length ? ` Its read actions still run: ${allowed.join(", ")}.` : "")
		+ " A deployment that needs writes can lift the switch.", "read_only");
}

/**
 * Refuses a call this deployment does not run: a withheld tool, or a write action of a mixed tool. Called with the
 * call's arguments, because for a mixed tool the action decides.
 */
export function assertExposed(tool: ToolSpec, policy: ToolPolicy, args?: any): void {
	if (!isExposed(tool, policy)) refuseHidden(tool.name, policy, tool.readActions);
	if (policy.readOnly && !isReadCall(tool, args)) {
		const action = effectiveAction(tool, args);
		throw new ArcGISError(`${tool.name}${action ? ` action=${action}` : ""} can change data, and this deployment runs `
			+ `read-only (MCP_READ_ONLY=1). Nothing was sent.`
			+ (tool.readActions?.length ? ` Read actions that still run: ${tool.readActions.join(", ")}.` : ""),
			"read_only");
	}
}
