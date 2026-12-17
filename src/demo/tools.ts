/**
 * The demo's tool surface, with no runtime in it: what the demo exposes, who it acts as, and one call.
 *
 * Both entries use this - the Node server (`MCP_DEMO=1`) and the Worker (`MCP_DEMO` var) - so a tool call behaves the
 * same wherever the demo runs. Read-only twice over: the allowlist below, and the policy that refuses a write action
 * before it is sent.
 */
import { setDefaultFetch, type ArcGISProps } from "../arcgis";
import { TOOLS } from "../tools";
import { assertExposed, type ToolPolicy } from "../tools/policy";
import { makeCtx } from "../tools/shared/context";
import { envelope, type Envelope } from "../tools/shared/mcp";
import { logCall } from "../tools/shared/safety";
import { DEMO_ORG_ID, DEMO_PORTAL, DEMO_USER } from "./dataset";
import { demoFetch } from "./fetch";

/** The tools the demo exposes: reads only, and only ones the sample dataset can answer. */
export const DEMO_TOOLS = ["portal_whoami", "portal_search", "portal_item", "portal_layer_read", "portal_audit",
	"portal_groups"];

export const DEMO_POLICY: ToolPolicy = { readOnly: true, allow: DEMO_TOOLS };

/** The signed-in user the demo acts as. Not a real account, and the token is never sent: the demo fetch ignores it. */
export const DEMO_PROPS: ArcGISProps = {
	username: DEMO_USER, fullName: "Dana Whitfield", role: "org_publisher", orgId: DEMO_ORG_ID,
	orgName: "Riverside County GIS (sample)", isPortal: true, portal: DEMO_PORTAL,
	accessToken: "demo-token-not-a-real-token", refreshToken: null, expiresAt: Number.MAX_SAFE_INTEGER,
};

let installed = false;

/** Points every ArcGIS request at the sample dataset. Idempotent: both entries call it before serving anything. */
export function installDemoData(): void {
	if (installed) return;
	installed = true;
	setDefaultFetch(demoFetch);
}

/** One tool call against the sample portal, through the same policy and envelope the MCP path uses. */
export async function invokeDemoTool(name: string, args: unknown): Promise<Envelope> {
	installDemoData();
	const tool = TOOLS.find((t) => t.name === name);
	if (!tool) {
		return { ok: false, error: `'${name}' is not part of the demo. It answers: ${DEMO_TOOLS.join(", ")}.`,
			code: "unknown_tool" };
	}
	const props: ArcGISProps = { ...DEMO_PROPS };
	const ctx = makeCtx(props, [], 50, { policy: DEMO_POLICY });
	const started = Date.now();
	const result = await envelope(props, () => {
		assertExposed(tool, DEMO_POLICY, args);
		return tool.handle(ctx, args as any);
	});
	logCall(props, { tool: tool.name, action: typeof (args as any)?.action === "string" ? (args as any).action : null,
		ok: result.ok, code: result.ok ? null : result.code, duration_ms: Date.now() - started,
		requests: ctx.budget?.used ?? 0 });
	return result;
}
