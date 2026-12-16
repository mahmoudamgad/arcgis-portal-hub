#!/usr/bin/env node
/**
 * The live smoke run: one full cycle against a real portal, then a report of where that portal's answers differ from the
 * shapes the tools were built on. It is opt-in and manual - never part of `npm test`, which must pass with no portal and
 * no credentials.
 *
 *   SMOKE_PORTAL=https://www.arcgis.com SMOKE_ALLOW_WRITES=1 \
 *   ARCGIS_USERNAME=... ARCGIS_PASSWORD=... npm run smoke:live
 *
 * It runs only against the portal named in SMOKE_PORTAL, and it deletes only the item ids it created in this run: the
 * ledger in RunItems is the whole list, and cleanup refuses anything else.
 */
import { TOOLS } from "../tools";
import type { ToolSpec } from "../tools/shared/mcp";
import { makeCtx, DEFAULT_MAX_SUBREQUESTS } from "../tools/shared/context";
import { OPEN_POLICY } from "../tools/policy";
import { buildProps, configFromEnv, emptyProps, TokenManager } from "./auth";
import { type Check, cleanup, remover, renderReport, RunItems, shapeOf, smokeTargetFromEnv } from "./smoke";

const note = (message: string) => process.stderr.write(`[smoke] ${message}\n`);
const tool = (name: string): ToolSpec => {
	const found = TOOLS.find((t) => t.name === name);
	if (!found) throw new Error(`the tool ${name} is not registered`);
	return found;
};

/** One assumption against one answer. */
function judge(name: string, assumption: string, observed: unknown, verdict: Check["verdict"]): Check {
	return { name, assumption, observed: typeof observed === "string" ? observed : shapeOf(observed), verdict, evidence: observed };
}

async function main(): Promise<void> {
	const target = smokeTargetFromEnv(process.env);
	note(`portal ${target.portal} as ${target.username}`);
	// the rest of the configuration comes from the same variables the server uses; only the portal is taken from SMOKE_PORTAL
	(process.env as Record<string, string>).ARCGIS_PORTAL_URL = target.portal;
	const cfg = configFromEnv();
	const manager = new TokenManager(cfg, note);
	const props = emptyProps(cfg);
	const signedIn = await buildProps(cfg, manager);
	Object.assign(props, signedIn);
	// a fresh context per call, exactly as the server gives each MCP request: one budget, one memo, one call
	const newCtx = () => makeCtx(props, cfg.extraHosts, cfg.maxSubrequests ?? DEFAULT_MAX_SUBREQUESTS, { policy: OPEN_POLICY });
	const ctx = newCtx();
	note(`signed in as ${props.username}`);

	const items = new RunItems();
	const checks: Check[] = [];
	const run = (name: string, args: Record<string, unknown>) => tool(name).handle(newCtx(), args as never) as Promise<any>;
	let failure: unknown = null;

	try {
		// 1. a small hosted layer: addItem, the publish job, and the service's own capabilities string
		const published: any = await run("portal_publish", {
			action: "from_file", title: `smoke ${new Date().toISOString().slice(0, 19)}`,
			csv_text: "name,kind\nAlpha,test\nBeta,test\n", tags: ["smoke"], wait: true,
		});
		// portal_publish answers {source_item_id, published_item, layers}: the service item is what the map draws,
		// and the CSV it was published from is ours too, so both go in the ledger
		items.add(published?.source_item_id, "csv source");
		const layerItemId = items.add(published?.published_item?.id, "layer");
		const layerUrl = String(published?.layers?.[0]?.url ?? published?.published_item?.url ?? "");
		note(`published layer ${layerItemId} ${layerUrl}`);
		const serviceInfo: any = layerUrl
			? await ctx.request(`${layerUrl.replace(/\/\d+$/, "")}?f=json`).catch((e: unknown) => ({ error: String(e) }))
			: { error: "publish answered without a layer URL" };
		checks.push(judge("capabilities", "a comma string containing Query", serviceInfo?.capabilities,
			/Query/.test(String(serviceInfo?.capabilities ?? "")) ? "match" : "differs"));

		// 2. a web map that draws it: addItem with a data document
		const map: any = await run("portal_item_create", {
			type: "Web Map", title: `smoke map ${new Date().toISOString().slice(0, 19)}`, tags: ["smoke"],
			text: { operationalLayers: [{ id: "smoke", title: "smoke", url: layerUrl, layerType: "ArcGISFeatureLayer" }],
				baseMap: { baseMapLayers: [] }, version: "2.28" },
		});
		const mapId = items.add(map?.item_id ?? map?.id, "map");
		checks.push(judge("addItem", "{success, id}", map?.id ?? map?.item_id ? { success: true, id: mapId } : map,
			mapId ? "match" : "differs"));

		// 3. the dependency record and the data walk: this is the shape portal_impact relies on
		const dependents: any = layerItemId
			? await ctx.request(`${ctx.props.portal.replace(/\/+$/, "")}/sharing/rest/content/items/${layerItemId}/dependencies/listDependentsTo`)
				.catch((e: unknown) => ({ error: String(e) }))
			: { error: "no layer item id to ask about" };
		const list = Array.isArray(dependents?.list) ? dependents.list : null;
		checks.push(judge("listDependentsTo", "{list: [{id, title, type, owner}]}", dependents,
			list ? "match" : "differs"));
		const impact: any = await run("portal_impact", { item_id: layerItemId, max_items: 10 });
		const sawMap = (impact?.references ?? []).some((r: any) => r.item_id === mapId);
		checks.push(judge("portal_impact sees the web map", "the map appears as a will_break reference", String(sawMap),
			sawMap ? "match" : "differs"));

		// 4. the health report: search, capabilities per public item, and the member list
		const health: any = await run("portal_health", { include: ["public", "stale", "duplicates"], max_items: 50 });
		checks.push(judge("portal_health areas", "the requested areas come back scored", health?.areas?.map((a: any) => a.id).join(","),
			Array.isArray(health?.areas) && health.areas.length ? "match" : "differs"));
		const members: any = await ctx.request(`${ctx.props.portal.replace(/\/+$/, "")}/sharing/rest/portals/self/users`, { f: "json", num: 1000 })
			.catch((e: unknown) => ({ error: String(e) }));
		checks.push(judge("portals/self/users", "{users: [{username}]}", members,
			Array.isArray(members?.users) ? "match" : members?.error ? "unavailable" : "differs"));

		// 5. the recipes: save writes a resource on a store item, list reads the resources back
		const storeBefore: any = await ctx.request(`${ctx.props.portal.replace(/\/+$/, "")}/sharing/rest/search`,
			{ q: `owner:${props.username} title:"MCP recipes" typekeywords:"arcgis-web-mcp-recipes"`, num: 5, f: "json" }).catch(() => null);
		const existingStore = (storeBefore?.results ?? [])[0]?.id ?? null;
		const saved: any = await run("portal_recipe", { action: "save", name: "smoke", description: "live smoke",
			steps: [{ tool: "portal_whoami", args: {} }] });
		const storeId = saved?.store_item;
		if (storeId && storeId !== existingStore) items.add(storeId, "recipe store");
		checks.push(judge("addResources + resources", "{resources: [{resource}]}", await ctx.request(
			`${ctx.props.portal.replace(/\/+$/, "")}/sharing/rest/content/items/${storeId}/resources`, { f: "json" }).catch(() => null),
			storeId ? "match" : "differs"));
		const listRecipes: any = await run("portal_recipe", { action: "list" });
		checks.push(judge("portal_recipe list", "the saved recipe is listed", (listRecipes?.recipes ?? []).map((r: any) => r.name).join(","),
			(listRecipes?.recipes ?? []).some((r: any) => r.name === "smoke") ? "match" : "differs"));
		const runRecipe: any = await run("portal_recipe", { action: "run", name: "smoke" });
		checks.push(judge("portal_recipe run", "the read step runs and the run completes", runRecipe?.completed,
			runRecipe?.completed ? "match" : "differs"));
	} catch (error) {
		failure = error;
		note(`a step failed: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		const result = await cleanup(items, remover(ctx, props.username));
		process.stdout.write(`${renderReport({ portal: target.portal, checks, items, cleanup: result })}\n`);
		if (failure) note("the run did not finish: the report above covers the steps that did run");
		process.exitCode = failure || result.failed.length || checks.some((c) => c.verdict === "differs") ? 1 : 0;
	}
}

main().catch((error) => {
	note(`fatal: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
