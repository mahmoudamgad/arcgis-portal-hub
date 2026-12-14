/**
 * What a deployment exposes, decided by the operator and not by the model: a read-only switch and a tool allowlist.
 * The per-tool annotations say what a tool CAN do; this says what this deployment lets it do. Both are enforced in
 * three places on purpose - the list the client sees, the wrapper every call goes through, and the two tools that can
 * reach a write without being one (portal_rest with a POST, portal_batch reaching another tool) - because a hidden
 * tool that can still be called is not hidden.
 */
import { ArcGISError } from "../arcgis";
import type { ToolSpec } from "./shared/mcp";

export type ToolPolicy = {
	/** Every tool that is not annotated read-only is withheld, and a write that still arrives is refused. */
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
 * portal_rest is the one tool that is neither: it can read anything and write anything. In read-only mode it stays
 * (its GETs are the escape hatch every other read tool leans on) and its POSTs are refused by the handler itself.
 */
export const DUAL_USE = "portal_rest";

export function isExposed(tool: ToolSpec, policy: ToolPolicy): boolean {
	if (policy.allow && !policy.allow.includes(tool.name)) return false;
	if (!policy.readOnly) return true;
	return isReadOnly(tool) || tool.name === DUAL_USE;
}

/** The tools this deployment lists. */
export function exposedTools(tools: ToolSpec[], policy: ToolPolicy): ToolSpec[] {
	return tools.filter((t) => isExposed(t, policy));
}

/**
 * The annotations a client should see: in read-only mode portal_rest advertises itself as a read, because that is all
 * it can do there. A tool that is withheld is not listed at all.
 */
export function visibleAnnotations(tool: ToolSpec, policy: ToolPolicy): ToolSpec["annotations"] {
	if (policy.readOnly && tool.name === DUAL_USE) return { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
	return tool.annotations;
}

/** The refusal every layer shares, so the message is the same wherever a hidden call is caught. */
export function refuseHidden(tool: string, policy: ToolPolicy): never {
	if (policy.allow && !policy.allow.includes(tool)) {
		throw new ArcGISError(`${tool} is not exposed by this deployment: MCP_TOOLS lists `
			+ `${policy.allow.join(", ")}. Nothing was sent.`, "tool_not_allowed");
	}
	throw new ArcGISError(`${tool} can change data, and this deployment runs read-only (MCP_READ_ONLY=1). Nothing was `
		+ "sent. Use a read tool, or ask the operator to lift the switch.", "read_only");
}

/** Refuses a call to a tool this deployment does not expose. */
export function assertExposed(tool: ToolSpec, policy: ToolPolicy): void {
	if (!isExposed(tool, policy)) refuseHidden(tool.name, policy);
}
