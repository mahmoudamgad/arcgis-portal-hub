/** portal_app: builds apps from the user's content; each kind lives in its own file next to this one. */
import { ArcGISError } from "../../arcgis";
import type { Ctx } from "../shared/context";
import { audit } from "../shared/safety";
import { createDashboard, WIDGET_HELP } from "./dashboard";
import { registerExbDeveloper } from "./developer";
import { EXB_WIDGET_HELP } from "./exb-build";
import { createExperience, experienceTemplates } from "./experience";
import { KIND_GUIDE } from "./guide";
import { customWidget } from "./exb-widget";
import { prepareFieldMaps } from "./fieldmaps";
import { createHubSite, HUB_HELP } from "./hub";
import { createInstant, instantTemplates, templateSettings } from "./instant";
import { createQuickCapture, QUICKCAPTURE_HELP } from "./quickcapture";
import { BLOCK_HELP, createStorymap, STORY_THEMES } from "./storymap";
import { createSurvey } from "../portal_survey123/draft";
import { APP_KINDS, type AppArgs } from "./types";

const CREATE = { instant: createInstant, dashboard: createDashboard, experience: createExperience, storymap: createStorymap,
	survey: createSurvey, fieldmaps: prepareFieldMaps, quickcapture: createQuickCapture, hub: createHubSite, exb_developer: registerExbDeveloper,
	exb_widget: async (_ctx: Ctx, args: AppArgs) => customWidget(args) } as const;

/**
 * Merges the free-form `options` bag into the arguments (a caller may put any of them there) and keeps the names that
 * are neither: those go back in the result as ignored_options, so nothing is dropped without a word.
 */
export function withOptions(args: AppArgs, known: Set<string> = new Set()): AppArgs {
	const options = (args.options ?? {}) as Record<string, unknown>;
	const { options: _drop, ...rest } = args;
	const merged: any = { ...rest, ...options };
	const ignored = Object.keys(options).filter((k) => !known.has(k));
	return { ...merged, ...(ignored.length ? { ignored_options: ignored } : {}) };
}

export async function app(ctx: Ctx, rawArgs: AppArgs, known?: Set<string>) {
	// A dashboard reads its arguments from the free-form options bag too (a caller may put them there), and anything the
	// dashboard does not know is named in the result instead of being dropped. The other kinds keep options for their own
	// settings (an Instant Apps template's), so it is not merged for them.
	const args = rawArgs.kind === "dashboard" ? withOptions(rawArgs, known) : rawArgs;
	const kind = args.kind;
	if (!kind || !APP_KINDS.includes(kind)) throw new ArcGISError(`kind must be one of: ${APP_KINDS.join(", ")}.`, "bad_argument");
	if ((args.action ?? "create") === "templates") {
		// every kind answers with its guide: the arguments create takes, which the tool description leaves out
		const guide = KIND_GUIDE[kind];
		if (kind === "instant") {
			const list = (await instantTemplates(ctx)).map(({ typeKeywords: _, ...t }) => t);
			if (!args.template) {
				return { kind, guide, templates: list, settings: "Give template to list that template's settings (the options create takes)." };
			}
			const wanted = args.template.toLowerCase().trim();
			const tpl = list.find((t) => t.id === wanted || t.name === wanted || t.title.toLowerCase() === wanted);
			if (!tpl) throw new ArcGISError(`No Instant Apps template '${args.template}'. Available: ${list.map((t) => t.name).join(", ")}`, "not_found");
			return { kind, template: tpl, settings: await templateSettings(ctx, { ...tpl, typeKeywords: [] }) };
		}
		if (kind === "experience") return { kind, guide, templates: experienceTemplates(), build_from_widgets: EXB_WIDGET_HELP };
		if (kind === "storymap") return { kind, guide, themes: STORY_THEMES, blocks: BLOCK_HELP };
		if (kind === "dashboard") return { kind, guide, widgets: WIDGET_HELP };
		if (kind === "quickcapture") return { kind, guide, options: QUICKCAPTURE_HELP };
		if (kind === "hub") return { kind, guide, content: HUB_HELP };
		return { kind, guide, templates: null };
	}
	const out: any = await CREATE[kind](ctx, args);
	// a custom widget is files for the user's own machine: nothing changed in ArcGIS, nothing to audit
	if (kind !== "exb_widget") audit(ctx.props, { tool: "portal_app", action: `create ${kind}`, target: out.app?.id ?? out.map?.id ?? null, ok: true });
	return { kind, ...out, ...(args.ignored_options?.length ? { ignored_options: args.ignored_options } : {}) };
}
