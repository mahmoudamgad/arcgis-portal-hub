/**
 * portal_solutions: ArcGIS Solutions, read only: find one in Esri's catalogue, see exactly what deploying it would
 * create, and see what has been deployed in the organization and which items each deployment is made of.
 * A Solution is an item of type "Solution" (read from ArcGIS Online, 2026-12: 2,599 public templates, 37 of the 40
 * most viewed owned by arcgis_solutions): a template has the typeKeyword Template, a deployment has Deployed, and both
 * carry solutionid-<id> and solutionversion-<n>. Its data lists the items: a template {itemId, type, item {title...},
 * dependencies, groups, estimatedDeploymentCostFactor...}, a deployment {itemId (the real item), type, dependencies,
 * groups}. Templates hold 1 to 52 items (median 12) that depend on each other, which is why deploying is done by the
 * ArcGIS Solutions app and not here: it takes hundreds of requests and rewrites every item's references.
 */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { itemCard } from "../shared/format";
import { base, getItem, requireId } from "../shared/lookup";

export const ESRI_SOLUTIONS_OWNER = "arcgis_solutions";
export type SolutionsArgs = {
  action?: "search" | "describe" | "deployed";
  query?: string;
  item_id?: string;
  max_items?: number;
  start?: number;
};

const versionOf = (keywords: string[] = []) =>
  keywords
    .find((k) => /^solutionversion-/i.test(k))
    ?.replace(/^solutionversion-/i, "") ?? null;
const solutionIdOf = (keywords: string[] = []) =>
  keywords.find((k) => /^solutionid-/i.test(k))?.replace(/^solutionid-/i, "") ??
  null;
const HOW_TO_DEPLOY =
  "Open ArcGIS Solutions from the app launcher (Apps > Solutions), find this solution by its title and click Deploy: " +
  "it creates every item in a new folder of your content.";

function card(it: any, portal: string) {
  const p = it.properties ?? {};
  return {
    ...itemCard(it, portal),
    snippet: it.snippet ?? null,
    version: versionOf(it.typeKeywords),
    solution_id: solutionIdOf(it.typeKeywords),
    learn_more: p.learnMoreUrl ?? null,
    demo: p.demoURL ?? p.demoUrl ?? null,
  };
}

async function find(
  ctx: Ctx,
  q: string,
  args: SolutionsArgs,
  sortField: string,
) {
  const num = Math.max(1, Math.min(Math.trunc(args.max_items ?? 20), 50));
  const res = await ctx.request(`${base(ctx)}/search`, {
    q,
    num,
    start: Math.max(1, Math.trunc(args.start ?? 1)),
    sortField,
    sortOrder: "desc",
  });
  const results: any[] = res.results ?? [];
  return {
    total: res.total ?? results.length,
    count: results.length,
    next_start: res.nextStart > 0 ? res.nextStart : null,
    solutions: results.map((r) => card(r, ctx.props.portal)),
  };
}

export async function solutions(ctx: Ctx, args: SolutionsArgs) {
  const action = args.action ?? "search";
  const text = (args.query ?? "").trim().replace(/["\\]/g, " ");
  if (action === "search") {
    // Esri's catalogue on ArcGIS Online; on a portal, whatever solution templates it holds
    const q = [
      'type:"Solution"',
      'typekeywords:"Template"',
      ...(ctx.props.isPortal ? [] : [`owner:${ESRI_SOLUTIONS_OWNER}`]),
      ...(text ? [`(${text})`] : []),
    ].join(" AND ");
    return {
      catalogue: ctx.props.isPortal
        ? "this portal's solution templates"
        : "Esri's ArcGIS Solutions",
      ...(await find(ctx, q, args, text ? "" : "numViews")),
      next: "action=describe with a solution's id lists what it would create.",
    };
  }
  if (action === "deployed") {
    const q = [
      'type:"Solution"',
      'typekeywords:"Deployed"',
      ...(!ctx.props.isPortal && ctx.props.orgId
        ? [`orgid:${ctx.props.orgId}`]
        : []),
      ...(text ? [`(${text})`] : []),
    ].join(" AND ");
    return {
      ...(await find(ctx, q, args, "modified")),
      next: "action=describe with a deployment's id lists the items it is made of.",
    };
  }
  if (action !== "describe")
    throw new ArcGISError(
      "action must be search | describe | deployed.",
      "bad_action",
    );
  const id = requireId(String(args.item_id ?? ""));
  const it = await getItem(ctx, id);
  if (it.type !== "Solution")
    throw new ArcGISError(
      `${id} is a ${it.type}, not a Solution.`,
      "bad_argument",
    );
  const keywords: string[] = it.typeKeywords ?? [];
  const deployed = keywords.includes("Deployed");
  const data =
    (await ctx.request(`${base(ctx)}/content/items/${id}/data`)) ?? {};
  const templates: any[] = Array.isArray(data.templates) ? data.templates : [];
  const byType: Record<string, number> = {};
  for (const t of templates)
    byType[String(t.type)] = (byType[String(t.type)] ?? 0) + 1;
  const portal = ctx.props.portal.replace(/\/+$/, "");
  const items = templates
    .slice(0, 80)
    .map((t) => ({
      type: t.type as string,
      title: (t.item?.title ?? null) as string | null,
      ...(deployed
        ? {
            id: t.itemId as string,
            ...(t.type === "Group"
              ? {}
              : { item_url: `${portal}/home/item.html?id=${t.itemId}` }),
          }
        : {}),
      depends_on: (t.dependencies ?? []).length,
    }));
  const p = it.properties ?? {};
  return {
    solution: card(it, ctx.props.portal),
    state: deployed
      ? "deployed"
      : keywords.includes("Template")
        ? "template"
        : "unknown",
    items_total: templates.length,
    by_type: Object.fromEntries(
      Object.entries(byType).sort((a, b) => b[1] - a[1]),
    ),
    items,
    ...(templates.length > items.length
      ? { truncated: `the first ${items.length} of ${templates.length} items` }
      : {}),
    ...(deployed
      ? {
          next: "Each item is managed with the other tools by its id (portal_item, portal_share, portal_app...).",
        }
      : {
          deploy: HOW_TO_DEPLOY,
          release_notes: p.releaseNotes ?? null,
          data_dictionary: p.dataDictionaryURL ?? null,
          note: "Deploying is not done by this tool: a solution's items depend on each other and are created by the ArcGIS Solutions app.",
        }),
  };
}
