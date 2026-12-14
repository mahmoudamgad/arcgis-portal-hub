/** portal_profile: the versions an app built against this portal must carry, read rather than guessed. */
import type { Ctx } from "../shared/context";
import { portalProfile, portalProfileBlock } from "../portal_app/profile";

export async function profileOf(ctx: Ctx) {
	const profile = await portalProfile(ctx);
	const block = portalProfileBlock(profile);
	return {
		...block,
		// the plain answers a caller usually wants first, then the per-field provenance
		enterprise: profile.enterprise,
		dashboards: profile.dashboards.version,
		chart: profile.chart.version,
		exb: profile.exb.version,
		estimated_fields: profile.estimated.map((e) => e.field),
	};
}
