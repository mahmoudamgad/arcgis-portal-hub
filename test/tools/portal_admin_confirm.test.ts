/** A2: users and roles change the organization, so every write confirms first, audits, and reads back. */
import { describe, expect, it } from "vitest";
import { tool as usersTool } from "../../src/tools/portal_users";
import { tool as rolesTool } from "../../src/tools/portal_roles";
import { tool as resourcesTool } from "../../src/tools/portal_item_resources";
import { fakeCtx, ID, props } from "../helpers";

const P = { ...props, portal: "https://gis.example.com/portal", orgName: "GIS", isPortal: true };
const call = (tool: any, ctx: any, args: Record<string, unknown>) => (tool.handle as any)(ctx, args, {});

describe("portal_users writes", () => {
	const routes = () => ({
		"/community/users/jdoe": () => ({ username: "jdoe", role: "org_user", disabled: false }),
		"/portals/self/users/jdoe/update": () => ({ success: true }),
	});

	it("refuses to change a role without confirm, and changes nothing", async () => {
		const { ctx, calls } = fakeCtx(routes(), P);
		await expect(call(usersTool, ctx, { action: "update", username: "jdoe", role: "org_admin" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		expect(calls.some((c) => c.url.endsWith("/update"))).toBe(false);
	});

	it("confirms, applies, and reports the role read back from the portal", async () => {
		let role = "org_user";
		const { ctx, calls } = fakeCtx({
			"/community/users/jdoe": () => ({ username: "jdoe", role, disabled: false }),
			"/portals/self/users/jdoe/update": () => { role = "org_admin"; return { success: true }; },
		}, P);
		const out: any = await call(usersTool, ctx, { action: "update", username: "jdoe", role: "org_admin", confirm: true });
		expect(out.before).toEqual({ role: "org_user", disabled: false });
		expect(out.after.role).toBe("org_admin"); // read back, not echoed from the arguments
		expect(calls.filter((c) => c.url.endsWith("/update"))).toHaveLength(1);
	});
});

describe("portal_roles writes", () => {
	it("refuses create, update and delete without confirm", async () => {
		const { ctx, calls } = fakeCtx({ "/portals/self/roles/add": () => ({ id: "r1", success: true }),
			"/portals/self/roles/r1/privileges": () => ({ privileges: ["portal:user:createItem"] }),
			"/portals/self/roles/r1": () => ({ id: "r1", name: "builder" }),
			"/portals/self/roles/r1/update": () => ({ success: true }),
			"/portals/self/roles/r1/delete": () => ({ success: true }) }, P);
		await expect(call(rolesTool, ctx, { action: "create", name: "builder", privileges: ["portal:user:createItem"] }))
			.rejects.toMatchObject({ code: "confirm_required" });
		await expect(call(rolesTool, ctx, { action: "update", role_id: "r1", privileges: ["portal:admin:updateUsers"] }))
			.rejects.toMatchObject({ code: "confirm_required" });
		await expect(call(rolesTool, ctx, { action: "delete", role_id: "r1" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		expect(calls.some((c) => c.url.endsWith("/add") || c.url.endsWith("/update") || c.url.endsWith("/delete"))).toBe(false);
	});

	it("reports the privileges read back after an update", async () => {
		let granted = ["portal:user:createItem"];
		const { ctx } = fakeCtx({
			"/portals/self/roles/r1/privileges": () => ({ privileges: granted }),
			"/portals/self/roles/r1/update": () => { granted = ["portal:admin:updateUsers"]; return { success: true }; },
		}, P);
		const out: any = await call(rolesTool, ctx, { action: "update", role_id: "r1", privileges: ["portal:admin:updateUsers"], confirm: true });
		expect(out.before_privileges).toEqual(["portal:user:createItem"]);
		expect(out.after_privileges).toEqual(["portal:admin:updateUsers"]);
	});
});

describe("item resources", () => {
	it("confirms writing and deleting a resource, and sends nothing while the answer is pending", async () => {
		const { ctx, calls } = fakeCtx({ [`/items/${ID}/removeResources`]: () => ({ success: true }) });
		await expect(call(resourcesTool, ctx, { item_id: ID, action: "add", name: "config/config.json", text: "{}" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		await expect(call(resourcesTool, ctx, { item_id: ID, action: "delete", name: "config/config.json" }))
			.rejects.toMatchObject({ code: "confirm_required" });
		expect(calls).toHaveLength(0);
		expect((await call(resourcesTool, ctx, { item_id: ID, action: "delete", name: "config/config.json", confirm: true })) as any)
			.toMatchObject({ deleted: true });
		expect(calls.at(-1)!.url).toContain(`/items/${ID}/removeResources`);
	});
});
