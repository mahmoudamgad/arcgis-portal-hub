/** portal_whoami: the signed-in user, their organization, and what the account can do. */
import type { Ctx } from "../shared/context";
import { base } from "../shared/lookup";

export async function whoami(ctx: Ctx) {
	const me = await ctx.request(`${base(ctx)}/community/self`);
	// portals/self names the organization and, on some Enterprise versions, the roleId that community/self leaves out.
	// A portal that does not answer it must not fail whoami: everything below falls back to what it did return.
	const org = await ctx.request(`${base(ctx)}/portals/self`).catch(() => null);
	const privileges: string[] = me.privileges ?? org?.user?.privileges ?? [];
	const roleId = me.roleId ?? org?.user?.roleId ?? null;
	const orgId = me.orgId ?? org?.id ?? ctx.props.orgId ?? null;
	const orgName = org?.name ?? ctx.props.orgName ?? null;
	const isPortal = typeof org?.isPortal === "boolean" ? org.isPortal : ctx.props.isPortal;
	// The shared props are what every other tool reads the organization from. A start-up sign-in that failed leaves
	// them empty, so the first successful whoami fills them in for the rest of the session.
	ctx.props.orgId = orgId;
	ctx.props.orgName = orgName;
	ctx.props.isPortal = isPortal;
	return {
		username: me.username, fullName: me.fullName ?? null, role: me.role ?? org?.user?.role ?? null, roleId,
		user_type: me.userLicenseTypeId ?? null, org: orgName, org_id: orgId,
		platform: isPortal ? "ArcGIS Enterprise" : "ArcGIS Online", portal: ctx.props.portal,
		can: {
			create_items: privileges.includes("portal:user:createItem"),
			publish_features: privileges.includes("portal:publisher:publishFeatures"),
			share_public: privileges.includes("portal:user:shareToPublic"),
		},
	};
}
