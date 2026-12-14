/** portal_whoami: the organization and role a federated Enterprise portal splits across two endpoints. */
import { describe, expect, it } from "vitest";
import { whoami } from "../../src/tools/portal_whoami/handler";
import { fakeCtx, props } from "../helpers";

/** A federated Enterprise portal whose start-up sign-in failed: the props still hold the placeholder. */
const enterprise = () => ({ ...props, portal: "https://gis.example.com/portal", isPortal: true, orgName: null,
	orgId: null, role: null });

describe("portal_whoami", () => {
	it("fills the organization and roleId from portals/self when community/self leaves them out", async () => {
		const { ctx } = fakeCtx({
			"/community/self": () => ({ username: "jdoe", fullName: "Jane Doe", role: "org_publisher", orgId: "ORG1",
				privileges: ["portal:user:createItem"] }),
			"/portals/self": () => ({ id: "ORG1", name: "GIS Department", isPortal: true, user: { roleId: "role-7" } }),
		}, enterprise());
		const out = await whoami(ctx) as Record<string, any>;
		expect(out.org).toBe("GIS Department");
		expect(out.org_id).toBe("ORG1");
		expect(out.roleId).toBe("role-7");
		expect(out.platform).toBe("ArcGIS Enterprise");
		expect(out.can.create_items).toBe(true);
		// the props every other tool reads are repaired, so a failed start-up does not leave them empty
		expect(ctx.props.orgName).toBe("GIS Department");
		expect(ctx.props.isPortal).toBe(true);
	});

	it("prefers the roleId community/self reports", async () => {
		const { ctx } = fakeCtx({
			"/community/self": () => ({ username: "jdoe", roleId: "from-self", role: "org_user" }),
			"/portals/self": () => ({ id: "ORG1", name: "GIS", isPortal: true, user: { roleId: "from-portal" } }),
		}, enterprise());
		expect((await whoami(ctx) as Record<string, any>).roleId).toBe("from-self");
	});

	it("still answers when the portal does not serve portals/self", async () => {
		const { ctx } = fakeCtx({
			"/community/self": () => ({ username: "jdoe", fullName: "Jane Doe", role: "org_user", orgId: "ORG1" }),
		}, enterprise());
		const out = await whoami(ctx) as Record<string, any>;
		expect(out.username).toBe("jdoe");
		expect(out.org).toBeNull();
		expect(out.org_id).toBe("ORG1");
	});
});
